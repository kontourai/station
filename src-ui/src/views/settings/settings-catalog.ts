import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { APP_SETTINGS_REGISTRY } from '@kontourai/station-contracts/settings-registry';
import type { IntlLocale } from '../../i18n/formatters';
import { interpolate } from '../../i18n/LocaleContext';
import { pseudoLocalize } from '../../i18n/pseudo';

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
  // An operator-approved native window for one Agent session (Cua Driver).
  | 'computer-access'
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

export const SETTINGS_SECTIONS = [
  {
    id: 'account-preferences',
    title: 'Your account',
    group: 'you',
    synonyms: ['profile', 'personal defaults', 'sign-in'],
  },
  {
    id: 'system',
    title: 'System',
    group: 'this-station',
    synonyms: ['backup', 'restore', 'reset'],
  },
  // archive#3313 (IA option A): the retired standalone Feature Previews view,
  // as a Station-scope section (previews persist on the Station).
  {
    id: 'feature-previews',
    title: 'Feature previews',
    group: 'this-station',
    synonyms: ['beta', 'experiments', 'early access'],
  },
  {
    id: 'answer-shares',
    title: 'Shared answers',
    group: 'this-station',
    synonyms: ['published replies', 'public links'],
  },
  // #4513: operator-only, like shared answers; the routes gate it.
  {
    id: 'github-automations',
    title: 'GitHub automations',
    group: 'this-station',
    synonyms: ['triggers', 'github rules'],
  },
  // #2067: which installed plugins each paired person can see. Station scope
  // because the grants live on this Station; operator-only, gated by the
  // route, the same way 'answer-shares' is gated by its own scope tier.
  {
    id: 'plugin-visibility',
    title: 'Plugin visibility',
    group: 'this-station',
    synonyms: ['extension access', 'plugin access'],
  },
  // Configuration the Browser and Device panes keep out of their chrome.
  {
    id: 'browser-devices',
    title: 'Browser & devices',
    group: 'this-station',
    synonyms: ['simulator', 'emulator', 'web browser'],
  },
  // Operator-only: approves Agent use of the operator's own desktop windows.
  {
    id: 'computer-access',
    title: 'Computer access',
    group: 'this-station',
    synonyms: ['computer use', 'desktop', 'window', 'cua'],
  },
  // #1973: operator-only, like plugin visibility: the hosts are machines
  // Station reaches with the operator's own ssh keys.
  {
    id: 'device-hosts',
    title: 'Device hosts',
    group: 'this-station',
    synonyms: ['ssh', 'remote simulator'],
  },
  {
    id: 'host-runtime',
    title: 'Host options',
    group: 'this-station',
    synonyms: ['runtime', 'environment', 'shell'],
  },
  // #2182: where this Station gets agents, skills, plugins and layouts from.
  {
    id: 'sources',
    title: 'Sources',
    group: 'this-station',
    synonyms: ['catalog', 'registry', 'repositories'],
  },
  // #2182: whether anything is sent, and whether there is anywhere to send
  // it. The disclosure card that lists what a payload contains moved here
  // with the toggle that decides it.
  // The SECTION is "Telemetry" and the ROW inside it is "Usage telemetry":
  // the two were the same words, so the nav offered a destination whose only
  // apparent content was itself, and the card's heading restated its first
  // row. The id stays `telemetry`.
  {
    id: 'telemetry',
    title: 'Privacy & sharing',
    group: 'this-station',
    synonyms: ['analytics', 'data collection', 'privacy'],
  },
  {
    id: 'diagnostics',
    title: 'Diagnostics',
    group: 'this-station',
    synonyms: ['troubleshoot', 'health', 'logs'],
  },
  {
    id: 'permissions',
    title: 'Permissions and safety',
    group: 'control',
    synonyms: [
      'sandbox',
      'approval policy',
      'allowed commands',
      'network access',
    ],
  },
  {
    id: 'agent-runs',
    title: 'Agent runs',
    group: 'control',
    synonyms: ['execution defaults', 'model defaults'],
  },
  {
    id: 'appearance',
    title: 'Appearance',
    group: 'you',
    synonyms: ['theme', 'colors', 'dark mode'],
  },
  // #2144 decision 2: chat behaviour is per-device, so it sits beside the
  // other choices this device makes for the person using it.
  {
    id: 'chat',
    title: 'Chat',
    group: 'you',
    synonyms: ['conversation', 'composer', 'transcript'],
  },
  {
    id: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    group: 'you',
    synonyms: ['hotkeys', 'key bindings'],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    group: 'you',
    synonyms: ['bell', 'alerts', 'inbox'],
  },
  // #2182: "Voice & Features" was two nouns because the section held one
  // thing that was not voice — mobile pairing. "Features" named no category
  // a reader could predict; it named the leftovers.
  {
    id: 'voice',
    title: 'Voice',
    group: 'you',
    synonyms: ['dictation', 'speech', 'microphone'],
  },
  // #2182: reaching this Station from a phone. It was the one non-voice row
  // of "Voice & Features", which is what made "Features" necessary.
  {
    id: 'pairing',
    title: 'Pairing',
    group: 'you',
    synonyms: ['connect device', 'qr code', 'devices with access'],
  },
  {
    id: 'station-routes',
    title: 'Routes',
    group: 'you',
    synonyms: ['station address', 'https', 'endpoints'],
  },
  // archive#3313: gates the Developer surface's sidebar/palette entries on
  // this device (a device setting — see contracts' developerToolsEnabled).
  {
    id: 'developer-tools',
    title: 'Developer tools',
    group: 'you',
    synonyms: ['debugging', 'developer mode'],
  },
  // #2144 decision 5: Knowledge keeps a group of its own this slice.
  // What this installed app is, and the notices a store release must carry.
  {
    id: 'about',
    title: 'About Station',
    group: 'you',
    synonyms: ['version', 'license', 'legal'],
  },
  {
    id: 'knowledge',
    title: 'Your knowledge',
    group: 'knowledge',
    synonyms: ['memory', 'personal notes'],
  },
] as const satisfies readonly {
  id: SettingsSectionId;
  title: string;
  group: SettingsNavGroup;
  synonyms: readonly string[];
}[];

const SETTINGS_CATALOG_SOURCE = [
  {
    id: 'account-status',
    title: 'Account status',
    section: 'account-preferences',
    keywords: ['sign in', 'account', 'sync'],
  },
  {
    id: 'account-preference-sync',
    title: 'Import previous preferences',
    section: 'account-preferences',
    keywords: ['account', 'sync', 'device', 'migration', 'preferences'],
  },
  {
    id: 'chat-default-send-mode',
    title: 'Default send mode',
    help: 'Choose how messages are sent during a running turn.',
    section: 'account-preferences',
    keywords: ['chat', 'send', 'queue', 'steer', 'follow-up'],
  },
  {
    id: 'about-you',
    title: 'About you',
    help: 'Optional. Added to the context of chats on Station’s own engine.',
    section: 'account-preferences',
    keywords: ['profile', 'role', 'technical detail', 'comfort', 'context'],
  },
  {
    id: 'personal-all-engines-approval',
    title: 'New chats (all engines)',
    section: 'account-preferences',
    keywords: ['all engines', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-codex-approval',
    title: 'New Codex chats',
    section: 'account-preferences',
    keywords: ['codex', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-claude-approval',
    title: 'New Claude chats',
    section: 'account-preferences',
    keywords: ['claude', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-muse-approval',
    title: 'New Muse chats',
    section: 'account-preferences',
    keywords: ['muse', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-opencode-approval',
    title: 'New OpenCode chats',
    section: 'account-preferences',
    keywords: ['opencode', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-acp-approval',
    title: 'New custom engine chats',
    section: 'account-preferences',
    keywords: ['acp', 'approval', 'full access', 'personal', 'default'],
  },
  {
    id: 'personal-antigravity-approval',
    title: 'New Antigravity chats',
    section: 'account-preferences',
    keywords: ['antigravity', 'approval', 'full access', 'personal', 'default'],
  },

  {
    id: 'desktop-app-updates',
    title: 'Desktop app updates',
    section: 'system',
    keywords: [
      'desktop app updater signed release channel automatic download restart',
    ],
    conditional: 'desktop',
  },
  {
    id: 'station-name',
    title: 'Station name',
    section: 'system',
    keywords: ['rename', 'name', 'computer name', 'station page'],
    configKeys: ['stationName'],
  },
  {
    id: 'show-release-notes',
    title: 'Show changelog after updates',
    section: 'system',
    configKeys: ['showReleaseNotesAfterUpdate'],
    keywords: ['release notes changelog what is new update startup'],
  },
  {
    id: 'core-app-updates',
    title: 'Connected Station server',
    section: 'system',
    keywords: ['update channel'],
  },
  {
    id: 'server-update-download-policy',
    title: 'Automatic server download',
    section: 'system',
    keywords: ['update download automatic server service'],
    configKeys: ['serverUpdateDownloadPolicy'],
  },
  {
    id: 'deployed-build',
    title: 'Build details',
    section: 'system',
    keywords: ['version provenance'],
  },
  {
    id: 'log-level',
    title: 'Log Level',
    section: 'system',
    configKeys: ['logLevel'],
  },
  {
    id: 'project-sharing',
    title: 'Project sharing with local accounts',
    section: 'system',
  },
  {
    id: 'local-accounts',
    title: 'Accounts and sign-in',
    section: 'system',
    help: 'Set up sign-in for invited people and manage their accounts.',
    keywords: [
      'local accounts',
      'sign-in',
      'login',
      'account administration',
      'username and password',
      'social login',
      'passkey',
      'OpenID Connect',
      'OIDC',
      'Project sharing',
    ],
  },
  {
    id: 'backup-restore',
    title: 'Settings Export & Import',
    section: 'system',
    keywords: ['export import settings backup restore'],
  },
  {
    id: 'reset-defaults',
    title: 'Reset Station settings',
    section: 'system',
    keywords: ['factory reset', 'reset to defaults'],
  },
  {
    id: 'reset-device-defaults',
    title: 'Restore device defaults',
    section: 'system',
    keywords: ['reset this device', 'device defaults', 'restore'],
  },
  {
    id: 'feature-previews',
    title: 'Feature previews',
    section: 'feature-previews',
    keywords: ['previews', 'experimental', 'feature previews'],
  },
  {
    id: 'enable-developer-tools',
    title: 'Enable developer tools',
    section: 'developer-tools',
    keywords: ['developer', 'logs', 'telemetry', 'debug', 'advanced'],

    configKeys: ['developerToolsEnabled'],
  },
  {
    id: 'experimental-account',
    title: 'Account and usage preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalAccountEnabled', 'accountDisplay'],
  },
  {
    id: 'experimental-flow',
    title: 'Flow delivery preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalFlowEnabled'],
  },
  {
    id: 'experimental-readiness',
    title: 'Veritas readiness preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalReadinessEnabled'],
  },
  {
    id: 'experimental-trust',
    title: 'Trust preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalTrustEnabled'],
  },
  {
    id: 'experimental-station-routes',
    title: 'Station routes preview',
    section: 'developer-tools',
    conditional: 'developer',
    keywords: ['routes', 'tailscale', 'lan', 'failover', 'connection'],
    configKeys: ['experimentalStationRoutesEnabled'],
  },
  {
    id: 'experimental-station-updates',
    title: 'Station updates preview',
    section: 'developer-tools',
    conditional: 'developer',
    keywords: ['updates', 'release notes'],
    configKeys: ['experimentalStationUpdatesEnabled'],
  },
  {
    id: 'experimental-sheet-gestures',
    title: 'Swipe actions preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalSheetGesturesEnabled'],
  },
  {
    id: 'experimental-inbox-row-actions',
    title: 'Inbox row actions preview',
    section: 'developer-tools',
    conditional: 'developer',
    configKeys: ['experimentalInboxRowActionsEnabled'],
  },
  {
    id: 'experimental-linked-pull-requests',
    title: 'Linked pull requests preview',
    section: 'developer-tools',
    conditional: 'developer',
    keywords: ['pull request', 'PR', 'search'],
    configKeys: ['experimentalLinkedPullRequestsEnabled'],
  },
  {
    id: 'shared-answers',
    title: 'Shared answers',
    section: 'answer-shares',
    keywords: ['permalink revoke expire'],
  },
  {
    id: 'github-automations',
    title: 'GitHub automations',
    section: 'github-automations',
    keywords: ['automation rules', 'sources', 'episodes', 'deliveries'],
  },
  {
    id: 'plugin-visibility',
    title: 'Plugin visibility',
    section: 'plugin-visibility',
    keywords: ['plugins share grant collaborator board panes'],
    conditional: 'operator',
  },
  {
    id: 'browser-project-settings',
    title: 'Browser agent access and local servers',
    section: 'browser-devices',
    keywords: [
      'browser javascript evaluate agent local server localhost share',
    ],
  },
  {
    id: 'device-setup',
    title: 'Device setup',
    section: 'browser-devices',
    // Hidden for the first release: shown only with Developer tools on.
    conditional: 'developer',
    keywords: ['simulator emulator hub agent device access share project'],
  },
  {
    id: 'computer-access',
    title: 'Computer access',
    section: 'computer-access',
    conditional: 'operator',
    keywords: ['computer use desktop window agent cua driver approve'],
  },
  {
    id: 'device-hosts',
    title: 'Device hosts',
    section: 'device-hosts',
    // The operator's own tool, and hidden for the first release: shown only to
    // the operator and only with Developer tools on. The routes behind it
    // still refuse anyone else.
    conditional: 'operator',
    requiresDeveloperTools: true,
    keywords: ['ssh remote simulator emulator'],
  },
  {
    id: 'host-runtime',
    title: 'Host diagnostics',
    section: 'host-runtime',
    keywords: ['environment prerequisites detected software'],
  },
  // ── Station host (#2182) ────────────────────────────────────────────────
  // Three settings whose subject is the machine: which shell a terminal
  // starts, which origin an MCP UI may be served from, and whether Veritas
  // evidence is allowed to raise a surface's trust on it. The shell's own
  // default is a HOST reading (`HOST_DERIVED_DEFAULTS`), which is the clearest
  // statement that these belong beside the prerequisite report rather than in
  // a general configuration bin.
  {
    id: 'terminal-shell',
    title: 'Terminal shell',
    section: 'host-runtime',
    configKeys: ['terminalShell'],
  },
  // #3994: terminal history retention, one row per setting.
  {
    id: 'terminal-history',
    title: 'Keep terminal history',
    section: 'host-runtime',
    keywords: ['retention journal scrollback disk usage clear'],
    configKeys: ['terminalHistoryEnabled'],
  },
  {
    id: 'terminal-history-location',
    title: 'Terminal history location',
    section: 'host-runtime',
    keywords: ['retention journal directory folder move'],
    configKeys: ['terminalHistoryDirectory'],
  },
  {
    id: 'terminal-history-max-age',
    title: 'Terminal history maximum age',
    section: 'host-runtime',
    keywords: ['retention journal days expire'],
    configKeys: ['terminalHistoryMaxAgeDays'],
  },
  {
    id: 'terminal-history-per-terminal',
    title: 'Maximum history per terminal',
    section: 'host-runtime',
    keywords: ['retention journal size limit mib'],
    configKeys: ['terminalHistoryMaxTerminalMiB'],
  },
  {
    id: 'terminal-history-total',
    title: 'Maximum total history',
    section: 'host-runtime',
    keywords: ['retention journal size limit mib budget'],
    configKeys: ['terminalHistoryMaxTotalMiB'],
  },
  {
    id: 'mcp-ui-host',
    title: 'MCP UI host',
    section: 'host-runtime',
    configKeys: ['mcpUiHost'],
  },
  {
    id: 'private-local-connection',
    title: 'Private connection for the Station app',
    section: 'host-runtime',
    keywords: ['pinned local host tls listener identity station open cli'],
    configKeys: ['pinnedLocalHost'],
  },
  {
    id: 'surface-trust',
    conditional: 'experimental-trust',
    title: 'Surface trust from Veritas evidence',
    section: 'host-runtime',
    configKeys: ['surfaceTrustFromVeritasEvidence'],
  },
  {
    id: 'attached-sessions-outside-projects',
    title: 'Conversations outside projects',
    section: 'host-runtime',
    keywords: ['activity claude code codex transcripts no project attached'],
    configKeys: ['attachedSessionsOutsideProjects'],
  },
  {
    id: 'conversation-retention',
    title: 'Archive older conversations',
    section: 'host-runtime',
    keywords: ['retention database archive sqlite compaction disk'],
    configKeys: ['conversationRetention'],
  },
  {
    id: 'desktop-nearby-discovery',
    title: 'Desktop nearby discovery',
    section: 'host-runtime',
    keywords: ['nearby local network bonjour mdns find stations desktop'],
    configKeys: ['desktopNearbyDiscovery'],
  },
  {
    id: 'external-session-history',
    title: 'Third-party history',
    section: 'host-runtime',
    keywords: [
      'other tools history import claude code codex opencode grok acp consent',
    ],
  },
  {
    id: 'device-helper-url',
    title: 'Device helper URL',
    section: 'host-runtime',
    // Hidden for the first release: shown only with Developer tools on.
    conditional: 'developer',
    keywords: ['device helper simulator emulator mobile capture'],
    configKeys: ['mobileDeviceHubUrl'],
  },
  {
    id: 'android-sdk-location',
    title: 'Android SDK location',
    section: 'host-runtime',
    keywords: ['android sdk android_home emulator adb avd path'],
    configKeys: ['androidSdkPath'],
  },
  {
    id: 'java-location',
    title: 'Java location',
    section: 'host-runtime',
    keywords: ['java jdk java_home android avdmanager emulator'],
    configKeys: ['javaHomePath'],
  },
  // Retired Feature Previews that became settings (2026-12-21).
  {
    id: 'dynamic-route-publications',
    title: 'Dynamic HTTPS routes',
    section: 'host-runtime',
    keywords: ['tailscale', 'approval origin', 'nearby', 'routes', 'https'],
    configKeys: ['dynamicRoutePublications'],
  },
  {
    id: 'local-v1-gateway',
    title: 'Local API gateway',
    section: 'host-runtime',
    keywords: ['openai', 'anthropic', 'v1', 'inference', 'gateway', 'api'],
    configKeys: ['localV1Gateway'],
  },
  {
    id: 'member-passkeys',
    title: 'Member passkeys',
    section: 'host-runtime',
    keywords: ['passkey', 'webauthn', 'sign in', 'accounts', 'members'],
    configKeys: ['memberPasskeys'],
  },
  {
    id: 'storage-size-samples',
    title: 'Daily database size samples',
    section: 'host-runtime',
    keywords: ['storage', 'database', 'size', 'growth', 'diagnostics'],
    configKeys: ['storageSizeSamples'],
  },
  // ── Sources (#2182) ─────────────────────────────────────────────────────
  // Where this Station gets agents, skills, plugins and layouts from. All
  // three were previously scattered through one undifferentiated card, so
  // nothing said they answer the same question.
  {
    id: 'registry-url',
    title: 'Registry URL',
    section: 'sources',
    configKeys: ['registryUrl'],
  },
  {
    id: 'default-skill-registries',
    title: 'Disable default skill registries',
    section: 'sources',
    configKeys: ['disableDefaultSkillRegistries'],
  },
  {
    id: 'distribution-profile',
    title: 'Layout sources',
    section: 'sources',
    configKeys: ['distributionProfile'],
  },
  // ── Usage telemetry (#2182) ─────────────────────────────────────────────
  // Whether anything is sent, and whether there is anywhere to send it.
  {
    id: 'usage-telemetry',
    title: 'Usage sharing',
    section: 'telemetry',
    configKeys: ['telemetryTier'],
  },
  {
    id: 'usage-disclosure',
    title: 'What usage sharing includes',
    section: 'telemetry',
    help: 'Review the fields this Station reports for each usage sharing choice.',
    keywords: [
      'usage disclosure',
      'telemetry disclosure',
      'counts',
      'events',
      'privacy',
    ],
  },
  {
    id: 'telemetry-destination',
    title: 'Telemetry destination',
    section: 'telemetry',
    keywords: ['endpoint', 'where telemetry goes', 'otel'],
  },
  {
    id: 'product-telemetry-delivery',
    title: 'Product delivery',
    section: 'telemetry',
    keywords: [
      'receiver',
      'acknowledgement',
      'queue',
      'dropped',
      'connection check',
    ],
  },
  {
    id: 'productTelemetryEndpoint',
    title: 'Product receiver address',
    section: 'telemetry',
    configKeys: ['productTelemetryEndpoint'],
    keywords: ['product', 'receiver', 'destination', 'endpoint'],
  },
  {
    id: 'productTelemetryKeyRef',
    title: 'Product receiver key reference',
    section: 'telemetry',
    configKeys: ['productTelemetryKeyRef'],
    keywords: ['receiver', 'secret binding', 'credential', 'key'],
  },
  {
    id: 'otel-delivery',
    title: 'Metrics and traces',
    section: 'telemetry',
    keywords: ['collector', 'otel', 'export', 'connection check'],
  },
  {
    id: 'otelTelemetryEndpoint',
    title: 'Collector address',
    section: 'telemetry',
    configKeys: ['otelTelemetryEndpoint'],
    keywords: ['collector', 'OTLP', 'destination', 'restart'],
  },
  {
    id: 'otelTelemetryKeyRef',
    title: 'Collector key reference',
    section: 'telemetry',
    configKeys: ['otelTelemetryKeyRef'],
    keywords: ['collector', 'secret binding', 'credential', 'restart'],
  },
  {
    id: 'diagnostics-bundle',
    title: 'Diagnostics bundle',
    section: 'diagnostics',
    keywords: ['health logs download'],
  },
  {
    id: 'diagnostics-troubleshoot',
    title: 'Troubleshoot with an agent',
    section: 'diagnostics',
    keywords: ['troubleshoot triage bug broken help support debug'],
  },
  // ── Permissions (#2182) ─────────────────────────────────────────────────
  // What agents may do without asking. `approval-guardian` is an always-on
  // screener rather than a fallback, which is why the Control group's caption
  // has to name both kinds of rule.
  {
    id: 'default-approval-mode',
    synonyms: ['execution policy', 'sandbox rules'],
    title: 'Default approval mode',
    section: 'permissions',
    keywords: [
      'approval',
      'permissions and safety',
      'auto approve',
      'ask first',
    ],
    configKeys: ['defaultApprovalMode'],
  },
  {
    id: 'approval-guardian',
    title: 'Approval guardian',
    section: 'permissions',
    configKeys: ['approvalGuardian'],
  },
  {
    id: 'chat-server-log-approval',
    title: 'Log requests in chat',
    section: 'permissions',
    keywords: ['server logs', 'diagnostics', 'read_logs', 'agent approval'],
    configKeys: ['chatServerLogApproval'],
  },
  {
    id: 'station-default-tools',
    title: 'Station tools in chats',
    section: 'permissions',
    keywords: ['station control', 'delegate', 'fork', 'default tools'],
    configKeys: ['stationDefaultTools'],
  },
  {
    id: 'keep-awake',
    title: 'Keep this computer awake while agents work',
    section: 'agent-runs',
    configKeys: ['keepAwakeWhileAgentsWork'],
    keywords: ['sleep', 'awake', 'battery', 'energy', 'lid', 'overnight'],
  },
  {
    id: 'default-model',
    title: 'Default model',
    section: 'agent-runs',
    configKeys: ['defaultModel', 'defaultLLMProvider'],
  },
  {
    id: 'default-region',
    title: 'Default Region',
    section: 'agent-runs',
    configKeys: ['region'],
  },
  {
    id: 'default-agent-instructions',
    title: 'Default Agent Instructions',
    section: 'agent-runs',
    configKeys: ['systemPrompt'],
  },
  {
    id: 'template-variables',
    title: 'Template Variables',
    section: 'agent-runs',
    configKeys: ['templateVariables'],
  },
  // The five below moved here from the dissolved `station-config` card
  // (#2182). Every one of them bounds or equips a RUN — which engine carries
  // the built-in agent, how many steps and output tokens a run may take, the
  // workspace a new chat gets, and whether that workspace is checkpointed —
  // so they belong with the values a run starts from, not in a card named
  // after a config file. Their `scope` stays `station`: it is read from each
  // key's own registry definition, not from this section (`scopeForEntry`).
  {
    id: 'builtin-agent-engine',
    title: 'Built-in agent engine',
    section: 'agent-runs',
    configKeys: ['builtinAgentEngineConnectionId'],
  },
  {
    id: 'default-max-turns',
    title: 'Default max turns',
    section: 'agent-runs',
    configKeys: ['defaultMaxTurns'],
  },
  {
    id: 'default-max-output-tokens',
    title: 'Default max output tokens',
    section: 'agent-runs',
    configKeys: ['defaultMaxOutputTokens'],
  },
  {
    id: 'default-workspace-isolation',
    title: 'New chat workspace',
    section: 'agent-runs',
    configKeys: ['defaultWorkspaceIsolation'],
  },
  {
    id: 'no-project-chat-folder',
    title: 'Chats without a project',
    section: 'agent-runs',
    keywords: ['no project', 'home folder', 'scratch', 'private folder'],
    configKeys: ['noProjectChatFolder'],
  },
  {
    id: 'workspace-checkpoints',
    title: 'Workspace checkpoints',
    section: 'agent-runs',
    configKeys: ['workspaceCheckpoints'],
  },
  {
    id: 'checkout-stale-after-commits',
    title: 'Stale checkout after commits',
    section: 'agent-runs',
    keywords: ['git', 'behind', 'upstream', 'pull'],
    configKeys: ['checkoutStaleAfterCommits'],
  },
  {
    id: 'checkout-stale-after-days',
    title: 'Stale checkout after days',
    section: 'agent-runs',
    keywords: ['git', 'behind', 'upstream', 'pull'],
    configKeys: ['checkoutStaleAfterDays'],
  },
  {
    id: 'usage-limit-auto-resume',
    title: 'Resume after usage limits',
    section: 'agent-runs',
    configKeys: ['usageLimitAutoResume'],
  },
  {
    id: 'claude-artifacts',
    title: 'Claude Code artifacts',
    section: 'agent-runs',
    configKeys: ['claudeArtifactsEnabled'],
    keywords: ['claude', 'artifact', 'publish', 'claude.ai', 'page'],
  },
  {
    id: 'chat-host-images',
    title: 'Chat images from the host',
    section: 'agent-runs',
    configKeys: ['chatHostImages'],
    keywords: ['image', 'screenshot', 'picture', 'reply', 'temporary folder'],
  },
  {
    id: 'continue-unattended-after-restart',
    title: 'Continue unattended work after restart',
    section: 'agent-runs',
    configKeys: ['continueUnattendedAfterRestart'],
    keywords: ['restart', 'interrupted', 'resume', 'task', 'delegated'],
  },
  {
    id: 'coordinator-chat',
    title: 'Coordinator chat',
    section: 'agent-runs',
    configKeys: ['coordinatorChat'],
    keywords: [
      'coordinator',
      'houston',
      'personal agent',
      'supervision',
      'wake',
    ],
  },
  {
    id: 'project-schedules',
    title: 'Project schedules',
    section: 'agent-runs',
    configKeys: ['projectSchedules'],
    keywords: ['schedule', 'cron', 'recurring', 'project', 'run now'],
  },
  {
    id: 'github-automation-observations',
    title: 'GitHub automation observations',
    section: 'agent-runs',
    configKeys: ['githubAutomationObservations'],
    keywords: [
      'github',
      'automation',
      'workflow',
      'issue',
      'pull request',
      'poll',
    ],
  },
  {
    id: 'github-automation-tasks',
    title: 'GitHub automation Tasks',
    section: 'agent-runs',
    configKeys: ['githubAutomationTasks'],
    keywords: ['github', 'automation', 'rule', 'steps', 'task'],
  },
  {
    id: 'isolated-github-repairs',
    title: 'Isolated GitHub repairs',
    section: 'agent-runs',
    configKeys: ['isolatedGitHubRepairs'],
    keywords: ['github', 'repair', 'docker', 'draft pull request'],
  },
  {
    id: 'pull-request-agent-feedback',
    title: 'Pull request agent feedback',
    section: 'agent-runs',
    configKeys: ['pullRequestAgentFeedback'],
    keywords: ['github', 'checks', 'review', 'merge', 'head review', 'settle'],
  },
  {
    id: 'task-tracker-follow-ups',
    title: 'Task tracker follow-ups',
    section: 'agent-runs',
    configKeys: ['taskTrackerFollowUps'],
    keywords: ['github', 'issue', 'comments', 'tracker', 'lead'],
  },
  {
    id: 'review-guides',
    title: 'Review guides',
    section: 'agent-runs',
    configKeys: ['reviewGuidesEnabled'],
  },
  {
    id: 'review-guide-model',
    title: 'Review guide model',
    section: 'agent-runs',
    configKeys: ['reviewGuideModel'],
  },
  {
    id: 'review-guide-instructions',
    title: 'Review guide instructions',
    section: 'agent-runs',
    configKeys: ['reviewGuideInstructions'],
  },
  // Retired Feature Previews that became settings (2026-12-21).
  {
    id: 'codex-bound-browser-device-tools',
    title: 'Codex browser and device tools',
    section: 'agent-runs',
    keywords: [
      'codex',
      'browser',
      'device',
      'bound channel',
      'station control',
    ],
    configKeys: ['codexBoundTools'],
  },
  {
    id: 'durable-station-agent',
    title: 'Resume agent turns after a crash',
    section: 'agent-runs',
    keywords: ['durable', 'restart', 'resume', 'journal', 'disconnect'],
    configKeys: ['durableStationAgent'],
  },
  {
    id: 'peer-delegation-recovery',
    title: 'Remote delegation recovery',
    section: 'agent-runs',
    keywords: ['paired station', 'delegation', 'recover', 'restart'],
    configKeys: ['peerDelegationRecovery'],
  },
  {
    id: 'fleet-consumer-probes',
    title: 'Check fleet models before use',
    section: 'agent-runs',
    keywords: ['fleet', 'probe', 'peer model', 'contributed model'],
    configKeys: ['fleetConsumerProbes'],
  },
  {
    id: 'plugin-tool-gateway',
    title: 'Plugin tools for external engines',
    section: 'agent-runs',
    keywords: ['plugin', 'gateway', 'codex', 'opencode', 'acp', 'tools'],
    configKeys: ['pluginToolGateway'],
  },
  // ── Chat (#2144 decision 2) ──────────────────────────────────────────────
  // These two MOVED here from 'appearance'. Their ids are unchanged, so every
  // `highlight=` deep link and every recorded highlight still resolves; what
  // changed is the `view=` each one belongs to, which is the documented soft
  // break — an old `?view=appearance&highlight=chat-font-size` link still
  // opens Settings and still reveals the row, it just opens the section the
  // row is in now.
  {
    id: 'chat-font-size',
    title: 'Chat font size',
    section: 'chat',
    // Device key only: this slider writes `chatFontSize` through the
    // device-settings store. The Station default (`defaultChatFontSize`) is
    // its own row, immediately below.
    configKeys: ['chatFontSize'],
  },
  // The Station default this device's slider falls back to (#2182). It is a
  // STATION-scope row inside the device box, which is exactly the case the
  // scope chip exists for: `containerScope="device"` makes it print a
  // "Station" chip that the device rows around it do not get. It sits here
  // rather than in a Station card because the question it answers —
  // "how big is chat text" — is the one the reader came to this card with.
  {
    id: 'default-chat-font-size',
    title: 'Default chat font size',
    section: 'chat',
    configKeys: ['defaultChatFontSize'],
  },
  {
    id: 'chat-return-behavior',
    title: 'Return in chat',
    section: 'chat',
    conditional: 'chat-workspace',
    keywords: ['enter key', 'send message', 'newline'],
    configKeys: ['chatReturnBehavior'],
  },
  {
    id: 'reply-signature',
    title: 'Reply signature',
    section: 'chat',
    conditional: 'chat-workspace',
    keywords: ['reply fields'],
    configKeys: ['replySignature'],
  },
  {
    id: 'model-picker-preferences',
    title: 'Model picker preferences',
    section: 'chat',
    keywords: ['favorites', 'hidden models', 'model order', 'recent models'],
    configKeys: ['modelPickerPreferences'],
  },
  {
    id: 'chat-title-model',
    title: 'Chat title model',
    section: 'chat',
    keywords: ['conversation title', 'generated title'],
    configKeys: ['titleModel'],
  },
  {
    id: 'prompt-suggestions',
    title: 'Suggest next prompt',
    section: 'chat',
    keywords: ['follow-up', 'recommendation', 'prediction', 'Claude', 'Codex'],
    configKeys: ['promptSuggestions'],
  },
  {
    // The id is the stable URL/palette identity and stays as minted even
    // though the title no longer matches it (#2144 slice 6 item B) — a
    // rename would break every deep link and every recorded highlight.
    id: 'smooth-answer-reveal',
    title: 'Answer delivery',
    section: 'chat',
    keywords: ['chat streaming steady cadence', 'smooth reveal'],
    configKeys: ['featureSettings'],
  },
  // The rows below had a device-settings contract row and no catalog row, so
  // Settings' own search could not find them at all. Where they COULD be
  // changed splits: the in-chat gear panel was the only surface for
  // `chat-dock-auto-hide` (`components/chat/ChatSettingsPanel.tsx` renders it
  // alongside font size and answer delivery; its other controls act on the
  // session rather than setting a device key). `diff-style` and `diff-wrap`
  // were never on that panel at all — they were reachable only from
  // `DiffPanel`'s own toolbar, whose style toggle and Wrap button write these
  // same two device keys, and had no Settings home.
  {
    id: 'show-estimated-costs',
    title: 'Show estimated costs',
    section: 'chat',
    keywords: ['usage', 'cost estimates', 'pricing', 'est.'],
    configKeys: ['showEstimatedCosts'],
  },
  {
    id: 'chat-dock-position',
    title: 'Dock position',
    section: 'chat',
    keywords: ['chat layout', 'layout and panes', 'left', 'right', 'bottom'],
    configKeys: ['dockSlotPlacement'],
  },
  {
    id: 'chat-dock-auto-hide',
    title: 'Auto-hide chat dock',
    section: 'chat',
    keywords: ['collapse idle dock'],
    configKeys: ['chatDockAutoHide'],
  },
  // #90 D9: the float-over-chat's auto-show preference, also in the in-chat
  // gear panel. It is a member of the `featureSettings` composite.
  {
    id: 'chat-auto-float-browser',
    title: 'Automatically show agent browser sessions',
    section: 'chat',
    keywords: ['float over chat', 'mini player', 'browser', 'agent browser'],
    configKeys: ['featureSettings'],
  },
  {
    id: 'diff-style',
    title: 'Diff view style',
    section: 'chat',
    keywords: ['unified', 'split', 'side by side', 'changed files'],
    configKeys: ['diffStyle'],
  },
  {
    id: 'diff-wrap',
    title: 'Diff line wrap',
    section: 'chat',
    keywords: ['wrap long lines', 'changed files'],
    configKeys: ['diffWrap'],
  },
  {
    id: 'confirm-conversation-delete',
    title: 'Ask before deleting a conversation',
    // #2182: moved from `appearance`. Whether deleting a conversation asks
    // first is a fact about conversations, not about how the app looks; it
    // sat under Appearance only because Appearance was where the device
    // toggles happened to live before Chat existed. Its id is unchanged, so
    // every `highlight=` link still resolves and heals to the new view.
    section: 'chat',
    keywords: ['confirm', 'confirmation', 'delete', 'undo', 'destructive'],
    configKeys: ['confirmConversationDelete'],
  },
  // Theme and accent keep their recorded deep links. Only keys written
  // by each row belong in configKeys. Other Appearance choices are searchable.
  {
    id: 'theme',
    title: 'Theme',
    section: 'appearance',
    configKeys: ['theme'],
    keywords: ['mode', 'dark', 'light', 'system', 'catppuccin'],
    searchKeywords: [
      'color theme',
      'flavor',
      'palette',
      'appearance',
      'interface font',
      'code font',
      'density',
      'dark mode',
      'light mode',
      'motion',
      'animation',
      'transitions',
    ],
  },
  {
    id: 'text-size',
    title: 'Text size',
    section: 'appearance',
    configKeys: ['textSize'],
    searchKeywords: ['font size', 'larger text', 'smaller text'],
  },
  {
    id: 'haptic-feedback',
    title: 'Haptic feedback',
    section: 'appearance',
    configKeys: ['hapticsEnabled'],
    conditional: 'mobile',
  },
  {
    id: 'terminal-screen-reader',
    title: 'Terminal screen reader mode',
    section: 'appearance',
    configKeys: ['terminalScreenReader'],
    keywords: ['accessibility', 'a11y', 'voiceover', 'nvda', 'announce'],
  },
  {
    id: 'accent-color',
    title: 'Accent color',
    section: 'appearance',
    configKeys: ['accentColor'],
    searchKeywords: ['named accent', 'theme accent', 'appearance'],
  },
  {
    id: 'skill-shortcuts',
    title: 'Skill shortcuts',
    section: 'keyboard-shortcuts',
    keywords: ['command skills', 'keyboard shortcut', 'run skills'],
    configKeys: ['skillShortcuts'],
  },
  {
    id: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    section: 'keyboard-shortcuts',
    configKeys: ['shortcutOverrides'],
    keywords: ['commands keys bindings customize'],
  },
  {
    id: 'push-notifications',
    title: 'Push notifications',
    section: 'notifications',
    configKeys: ['featureSettings'],
    keywords: ['inbox alerts'],
    searchKeywords: [
      'quiet hours',
      'do not disturb',
      'notification sounds',
      'agent notifications',
      'hide content',
      'lock screen',
    ],
  },
  {
    id: 'speech-to-text',
    title: 'Dictation',
    section: 'voice',
    keywords: [
      'speech-to-text',
      'stt',
      'microphone',
      'mic',
      'transcribe',
      'transcription',
      'voice input',
    ],
    configKeys: ['sttProvider'],
  },
  {
    id: 'text-to-speech',
    // #2182: this row and `tts-readback` below read as one control — both
    // said "text to speech" and both parenthesised the other's job. This one
    // picks WHICH service speaks; that one decides WHETHER anything is read
    // without being asked.
    title: 'Read aloud',
    section: 'voice',
    keywords: ['text-to-speech', 'tts', 'playback', 'speaking voice', 'speed'],
    configKeys: ['ttsProvider'],
  },
  {
    id: 'voice-tests',
    title: 'Test microphone and transcription',
    section: 'voice',
    keywords: ['mic test', 'input level', 'muted', 'dictation problem'],
  },
  {
    id: 'talk',
    title: 'Talk',
    section: 'voice',
    keywords: ['call', 'conversation', 'station voice', 'hands-free'],
  },
  {
    id: 'message-context',
    title: 'Message context',
    section: 'chat',
    keywords: ['context providers'],
  },
  {
    id: 'voice-pill',
    title: 'Voice pill',
    section: 'voice',
    keywords: ['speech-to-speech', 's2s', 'realtime', 'nova'],
    configKeys: ['featureSettings'],
  },
  {
    id: 'tts-readback',
    title: 'Read replies aloud',
    section: 'voice',
    configKeys: ['featureSettings'],
  },
  {
    // Devices with access, people and other Stations moved to the Station page;
    // this row is the way there, and what a search for any of them finds.
    id: 'station-page',
    title: 'Station',
    section: 'pairing',
    keywords: [
      'people',
      'pairing',
      'pair device',
      'devices',
      'connect a device',
      'other stations',
    ],
    // #3557: a person's own access tokens render in this section.
    searchKeywords: ['access tokens', 'personal access tokens'],
    configKeys: [],
  },
  {
    id: 'lan-discovery',
    title: 'Let nearby devices find this Station',
    section: 'pairing',
    searchKeywords: ['LAN', 'nearby', 'discovery', 'Bonjour'],
    configKeys: ['lanDiscoveryEnabled'],
  },
  {
    id: 'open-last-station',
    title: 'Open last Station on launch',
    section: 'pairing',
    keywords: ['reconnect', 'startup', 'last connection', 'phone'],
    configKeys: ['openLastStationOnLaunch'],
    conditional: 'mobile',
  },
  {
    id: 'station-routes',
    title: 'Routes',
    section: 'station-routes',
    conditional: 'experimental-station-routes',
    keywords: [
      'tailscale',
      'lan',
      'address',
      'failover',
      'connection',
      'remote access',
      'caddy',
      'cloudflare',
      'relay',
    ],
    configKeys: ['trustedConsentOrigin'],
  },
  {
    id: 'personal-knowledge-store',
    title: 'Your knowledge',
    section: 'knowledge',
    keywords: ['personal project obsidian adapter root vault'],
  },
  {
    id: 'knowledge-conversation-history',
    title: 'Past conversations in Knowledge',
    section: 'knowledge',
    keywords: ['chat history', 'search', 'root:conversations'],
    configKeys: ['knowledgeStores'],
  },
  {
    // Replaced the `private-memory` preview on 2026-12-24; off by default.
    id: 'private-memory',
    title: 'Private memory',
    section: 'knowledge',
    keywords: ['memory', 'remember', 'brief', 'private', 'recall'],
    configKeys: ['privateMemory'],
  },
  // ── About ── appended last so earlier rows keep their order.
  {
    id: 'app-version',
    title: 'Version',
    section: 'about',
    keywords: ['build', 'release', 'channel', 'commit'],
  },
  {
    id: 'open-source-licenses',
    title: 'Open source licenses',
    section: 'about',
    keywords: ['third party', 'notices', 'attribution', 'oss'],
  },
  {
    id: 'legal',
    title: 'Legal',
    section: 'about',
    keywords: ['privacy policy', 'license', 'support', 'terms'],
  },
] as const satisfies readonly Omit<SettingsCatalogEntry, 'scope'>[];

export type SettingsCatalogId = (typeof SETTINGS_CATALOG_SOURCE)[number]['id'];

const SETTINGS_MESSAGES = {
  paletteTitle: 'Settings: {target}',
  paletteGroup: 'Settings',
  scopeStation: 'Saved to this Station.',
  scopeDefaults: 'Saved as Station defaults.',
  scopeAccount:
    'Saved to your account on this Station when signed in; otherwise saved on this device.',
  scopePersonal: 'Managed by the Station operator.',
  scopeDevice: 'Saved to this device.',
  scopeMixed: 'Exports and imports include this Station and this device.',
  scopeTemporary: 'Available only for this session.',
  scopeInformational: 'Status and guidance for this Station.',
  unavailableHaptics:
    'Available on a mobile device with haptic feedback support.',
  unavailableMobile: 'Available in the mobile app.',
  unavailableDesktop: 'Available in the desktop app.',
  unavailableStatus: 'Unavailable',
  targetUnavailable: 'That Settings target is no longer available.',
  targetTimedOut:
    'This Settings control is not available yet. Try again or search Settings.',
  revealed: '{target} revealed in Settings.',
} as const;

export type SettingsMessageKey = keyof typeof SETTINGS_MESSAGES;

/** Lazy settings-local locale formatter; substitutions retain their own text. */
export function formatSettingsMessage(
  key: SettingsMessageKey,
  locale: IntlLocale,
  values?: Record<string, string | number>,
): string {
  const template = SETTINGS_MESSAGES[key];
  return interpolate(
    import.meta.env.DEV && locale === 'en-XA'
      ? pseudoLocalize(template)
      : template,
    values,
  );
}

export function localizedSettingsTargetLabel(
  id: SettingsCatalogId,
  locale: IntlLocale,
): string {
  const title = CATALOG_BY_ID.get(id)?.title;
  if (!title) throw new Error(`Unknown Settings target: ${id}`);
  return import.meta.env.DEV && locale === 'en-XA'
    ? pseudoLocalize(title)
    : title;
}

const SETTING_SCOPE_OVERRIDES: Readonly<
  Partial<Record<SettingsCatalogId, NonNullable<SettingsCatalogEntry['scope']>>>
> = {
  'backup-restore': 'mixed',
  'project-sharing': 'station',
  // #2144 slice 6 item F: in the Station's System section, but it writes
  // this device's store and nothing on the Station.
  'reset-device-defaults': 'device',
  // #2144 slice 6 item D: a derived status line with no writer, inside a
  // section whose other rows are all Station-scope writes.
  'telemetry-destination': 'informational',
  'usage-disclosure': 'informational',
  'personal-knowledge-store': 'personal',
  'deployed-build': 'informational',
  'message-context': 'temporary',
  'voice-tests': 'informational',
  // Says what a call needs; each call asks for its own choices.
  talk: 'informational',
  // Stored in `AppConfig.userProfile`, which is Station-wide, although the row
  // sits on the account preferences page until Settings › Account exists.
  'about-you': 'station',
  // A way to the Station page; it writes nothing.
  'station-page': 'informational',
};

/**
 * The write authority each registry declares for its own key.
 *
 * Both registries carry `scope` on every definition (`settings-registry.ts`
 * for the Station document, `device-settings.ts` for this device's store), so
 * a row that names a key has an authoritative answer and never has to be
 * guessed at from where it is rendered.
 */
const SCOPE_BY_CONFIG_KEY: ReadonlyMap<
  string,
  NonNullable<SettingsCatalogEntry['scope']>
> = new Map(
  [...APP_SETTINGS_REGISTRY, ...DEVICE_SETTINGS_REGISTRY].map((definition) => [
    String(definition.key),
    definition.scope as NonNullable<SettingsCatalogEntry['scope']>,
  ]),
);

/**
 * The scope a row with NO config key gets, from the section it sits in.
 *
 * This is a last resort, not the rule — see `scopeForEntry`. A status
 * reading, a surface or a button has no registry definition to ask, so the
 * section's own storage character is the only honest answer available.
 */
function scopeForKeylessSection(
  section: SettingsSectionId,
): NonNullable<SettingsCatalogEntry['scope']> {
  // No `agent-runs` branch. It used to return 'defaults', and it could never
  // execute because every Agent runs row names a config key that one of the
  // two registries defines — so each takes its scope from that definition in
  // `scopeForEntry` and none reaches this fallback. (What DOES reach it: a
  // row with no key, and a row whose first key neither registry defines.
  // Today that is fifteen keyless rows, none of them in Agent runs.) A branch
  // that cannot run is a claim nothing checks; a keyless Agent runs row added
  // later would get `station` from the default below, which is right for
  // anything that is not one of the registry's six `defaults` keys — and those
  // six all have keys.
  if (
    section === 'appearance' ||
    section === 'chat' ||
    section === 'keyboard-shortcuts' ||
    section === 'notifications' ||
    section === 'voice' ||
    section === 'developer-tools'
  )
    return 'device';
  if (
    section === 'host-runtime' ||
    section === 'diagnostics' ||
    section === 'about'
  )
    return 'informational';
  return 'station';
}

/**
 * Which document an edit to this row is written to.
 *
 * Read from the row's OWN key, not from the section it is rendered in
 * (#2182). A section is an information-architecture choice and is expected to
 * move; `scope` is a persistence fact and must not move with it. This field is
 * published to agents in `src-server/generated/settings-registry.json`, so
 * deriving it from the section let "which card is this under" silently decide
 * "which document does an agent write": filing `default-chat-font-size` under
 * Chat would have flipped it from `station` to `device`, and filing the
 * per-run Station controls under the defaults card would have flipped them to
 * `defaults`, contradicting the closed six-key `defaults` list that
 * `packages/contracts/src/__tests__/settings-registry.test.ts` pins.
 *
 * The FIRST config key, matching `scripts/gen-settings-registry.ts`: a row
 * with several keys is one control over one primary value, and that is the
 * key the published artifact names.
 *
 * `SETTING_SCOPE_OVERRIDES` still has the final say — it exists for the rows
 * whose registry answer is true of the KEY but not of what this row does with
 * it (a derived status line, an export that spans both documents).
 */
function scopeForEntry(
  id: SettingsCatalogId,
  section: SettingsSectionId,
  configKeys: readonly string[] | undefined,
): NonNullable<SettingsCatalogEntry['scope']> {
  const override = SETTING_SCOPE_OVERRIDES[id];
  if (override) return override;
  if (section === 'account-preferences' || id === 'smooth-answer-reveal')
    return 'account';
  const declaredKey = configKeys?.[0];
  const declared = declaredKey
    ? SCOPE_BY_CONFIG_KEY.get(declaredKey)
    : undefined;
  return declared ?? scopeForKeylessSection(section);
}

/** Every entry has write authority metadata, derived once from its own key. */
type SettingsCatalogWithScope = readonly (SettingsCatalogEntry & {
  readonly id: SettingsCatalogId;
  readonly scope: NonNullable<SettingsCatalogEntry['scope']>;
})[];

export const SETTINGS_CATALOG = SETTINGS_CATALOG_SOURCE.map((entry) => ({
  ...entry,
  // `configKeys` is absent from the literal type of every keyless row, and
  // the source is a union, so read this through the declared shape.
  scope: scopeForEntry(
    entry.id,
    entry.section,
    (entry as Omit<SettingsCatalogEntry, 'scope'>).configKeys,
  ),
})) as SettingsCatalogWithScope;

export interface SettingsPaletteCommand {
  id: `settings:${SettingsCatalogId}` | `settings:section:${SettingsSectionId}`;
  label: string;
  keywords: readonly string[];
  scope: NonNullable<SettingsCatalogEntry['scope']>;
  /** An unavailable target still explains itself; it never pretends to navigate. */
  unavailable?: boolean;
  /** Which runtime condition withholds the target, for the honest explanation. */
  unavailableReason?: 'mobile' | 'desktop';
  view: SettingsSectionId;
  highlight?: SettingsCatalogId;
}

export function unavailableSettingsPlatform(
  entry: SettingsCatalogEntry,
  profile: { isMobile: boolean; isDesktop: boolean },
) {
  if (entry.conditional === 'mobile' && !profile.isMobile) return 'mobile';
  if (entry.conditional === 'desktop' && !profile.isDesktop) return 'desktop';
}

export function settingsPlatformMessage(
  id: string,
  platform: 'mobile' | 'desktop',
  locale: IntlLocale,
) {
  return formatSettingsMessage(
    platform === 'desktop'
      ? 'unavailableDesktop'
      : id === 'haptic-feedback'
        ? 'unavailableHaptics'
        : 'unavailableMobile',
    locale,
  );
}

const CATALOG_BY_ID = new Map<string, SettingsCatalogEntry>(
  SETTINGS_CATALOG.map((entry) => [entry.id, entry]),
);
const REGISTRY_BY_KEY = new Map(
  [...APP_SETTINGS_REGISTRY, ...DEVICE_SETTINGS_REGISTRY].map((entry) => [
    String(entry.key),
    entry,
  ]),
);

/**
 * The registry definitions a catalog entry's config keys resolve to, in key
 * order. One lookup, two consumers: `matchingSettingsRows` (the Settings
 * search corpus) and `settingsPaletteCommands` (the palette's keywords). A
 * key with no definition yields nothing here; the key itself is still
 * searchable through each caller's own key list.
 */
function registryDefinitionsFor(entry: SettingsCatalogEntry) {
  return (entry.configKeys ?? [])
    .map((key) => REGISTRY_BY_KEY.get(key))
    .filter((definition) => definition !== undefined);
}

export function settingsRow(id: string) {
  const entry = CATALOG_BY_ID.get(id);
  return {
    id,
    title: entry?.title ?? `[missing settings catalog entry: ${id}]`,
    'data-catalog-id': id,
  } as const;
}

export function settingsCatalogEntryForConfigKey(key: string) {
  return SETTINGS_CATALOG.find((entry) => entry.configKeys?.includes(key));
}

/**
 * Sections gated on the caller being the instance operator (#2067), derived
 * from the catalog rather than listed by hand so a second one is covered the
 * day it is added.
 */
export const OPERATOR_ONLY_SECTION_IDS: ReadonlySet<string> = new Set(
  SETTINGS_CATALOG.filter((entry) => entry.conditional === 'operator').map(
    (entry) => entry.section,
  ),
);

/**
 * Operator-only sections that need positive evidence of the operator before
 * they are offered or mounted: every one but the section that owns the
 * operator read, which draws its own error and Retry when that read fails. A
 * refusal (403) and any other failure (500) prove nothing about the caller, so
 * the rest stay hidden on both.
 */
export const OPERATOR_PROOF_SECTION_IDS: ReadonlySet<string> = new Set(
  [...OPERATOR_ONLY_SECTION_IDS].filter((id) => id !== 'plugin-visibility'),
);

export function matchingSettingsRows(
  query: string,
  /**
   * Whether this caller is known to be the instance operator (#2067).
   * Absent reads as "not known to be" — the fail-closed direction — so a
   * collaborator's Settings search cannot offer a jump to a section the
   * server will refuse to populate.
   */
  options: {
    isOperator?: boolean;
    developerToolsEnabled?: boolean;
    experimentalTrustEnabled?: boolean;
    experimentalStationRoutesEnabled?: boolean;
    chatWorkspaceEnabled?: boolean;
  } = {},
): readonly SettingsCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return SETTINGS_CATALOG.filter((entry) => {
    if (
      (entry.conditional === 'developer' || entry.requiresDeveloperTools) &&
      options.developerToolsEnabled !== true
    )
      return false;
    if (
      entry.conditional === 'experimental-trust' &&
      options.experimentalTrustEnabled !== true
    )
      return false;
    if (
      entry.conditional === 'experimental-station-routes' &&
      options.experimentalStationRoutesEnabled !== true
    )
      return false;
    if (entry.conditional === 'chat-workspace' && !options.chatWorkspaceEnabled)
      return false;
    if (entry.conditional === 'operator' && options.isOperator !== true) {
      return false;
    }
    // `help` is the sentence the row renders beside its control, so it is the
    // phrasing somebody who remembers the CONSEQUENCE rather than the name
    // will type ("agent run steps", not "defaultMaxTurns"). Searching the
    // label and description but not the help text made the one sentence the
    // UI actually shows the one sentence search could not find.
    const registryText = registryDefinitionsFor(entry).flatMap((definition) => [
      definition.label,
      definition.description,
      definition.help,
    ]);
    return [
      entry.title,
      entry.help,
      ...(entry.keywords ?? []),
      ...(entry.searchKeywords ?? []),
      ...(entry.synonyms ?? []),
      ...(entry.configKeys ?? []),
      ...registryText,
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });
}

/**
 * The palette projects this one inventory. It deliberately carries data, not
 * handlers or DOM queries: command execution remains at the palette's one
 * guarded choke point and labels can become locale-aware at render time.
 */
export function settingsPaletteCommands(options: {
  isMobile: boolean;
  isDesktop: boolean;
  includeSections?: boolean;
  /**
   * Whether the operator read answered, so this caller is known to be the
   * operator. Absent reads as not known: a section that needs that proof
   * (`OPERATOR_PROOF_SECTION_IDS`) is then not offered.
   */
  isOperator?: boolean;
  developerToolsEnabled?: boolean;
  experimentalTrustEnabled?: boolean;
  experimentalStationRoutesEnabled?: boolean;
  chatWorkspaceEnabled?: boolean;
}): readonly SettingsPaletteCommand[] {
  // #2067: plugin visibility is deliberately NOT filtered by
  // `conditional: 'operator'` here. Filtering on an operator fact the palette
  // does not hold removed the entry for EVERYONE including the operator, which
  // is a capability removal dressed as a fix. So the palette offers it,
  // exactly as it offers `answer-shares`, which is credential-gated in the
  // same way. DISCLOSED RESIDUAL: a collaborator who reaches it through the
  // PALETTE (not the Settings search, which IS filtered —
  // `matchingSettingsRows`) lands on Settings with a highlight that finds
  // nothing. A cosmetic no-op carrying no plugin data.
  //
  // A section behind Developer tools is offered only where those are on, and
  // the palette then asks for the operator read, so it is offered on proof:
  // `isOperator` (`OPERATOR_PROOF_SECTION_IDS`).
  const rows = SETTINGS_CATALOG.filter(
    (entry) =>
      (!OPERATOR_PROOF_SECTION_IDS.has(entry.section) ||
        options.isOperator === true) &&
      (!(entry.conditional === 'developer' || entry.requiresDeveloperTools) ||
        options.developerToolsEnabled === true) &&
      (entry.conditional !== 'experimental-trust' ||
        options.experimentalTrustEnabled === true) &&
      (entry.conditional !== 'experimental-station-routes' ||
        options.experimentalStationRoutesEnabled === true) &&
      (entry.conditional !== 'chat-workspace' ||
        options.chatWorkspaceEnabled === true),
  ).map((entry) => {
    const unavailable = unavailableSettingsPlatform(entry, options);
    return {
      id: `settings:${entry.id}` as SettingsPaletteCommand['id'],
      label: entry.title,
      keywords: [
        'settings',
        entry.title,
        entry.section,
        ...(entry.help ? [entry.help] : []),
        ...(entry.keywords ?? []),
        ...(entry.searchKeywords ?? []),
        ...(entry.synonyms ?? []),
        ...(entry.configKeys ?? []),
        // The same consequence sentences the Settings search matches on, so
        // the two entry points answer the same query. Labels/descriptions are
        // deliberately NOT lifted here: the palette already carries
        // `entry.title` and the config keys, and the registry label is
        // usually the title restated.
        ...registryDefinitionsFor(entry).map((definition) => definition.help),
      ],
      ...(unavailable
        ? { unavailable: true, unavailableReason: unavailable }
        : {}),
      scope: entry.scope ?? 'informational',
      view: entry.section,
      highlight: entry.id as SettingsCatalogId,
    } satisfies SettingsPaletteCommand;
  });
  if (!options.includeSections) return rows;
  const availableSections = new Set(
    rows.filter((row) => !('unavailable' in row)).map((row) => row.view),
  );
  const sections = SETTINGS_SECTIONS.filter(({ id }) =>
    availableSections.has(id),
  ).map(
    ({ id, title, synonyms }): SettingsPaletteCommand => ({
      id: `settings:section:${id}`,
      label: title,
      keywords: [`settings ${title}`, ...synonyms],
      scope: 'informational',
      view: id,
    }),
  );
  return [...sections, ...rows];
}
