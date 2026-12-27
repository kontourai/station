import { CLEAN_ID_PATTERN } from './agent-identity.js';
import { type AppConfig, templateVariableFormatError } from './config.js';
import {
  DEFAULT_UPDATE_DOWNLOAD_POLICY,
  UPDATE_DOWNLOAD_POLICIES,
} from './system-status.js';

/**
 * Station#settings-revamp slice 1 — the declarative settings registry
 * (docs/design/settings-architecture.md §4 "Mechanism: the settings
 * registry"). One definition per PERSISTED `AppConfig` field: scope,
 * validation descriptor, label/description, and (when relevant) which env
 * var can override it. Everything downstream — the typed `PUT /config/app`
 * write path, `GET /config/app` provenance, and (later slices) the
 * registry-driven Settings UI — derives from this module instead of a
 * parallel, driftable list.
 *
 * Descriptor-based rather than a schema library (e.g. zod): `packages/
 * contracts` stays dependency-free. Composite fields (structured
 * objects/arrays) are validated by the existing AJV file schema
 * (`schemas/app.schema.json`) and rendered by custom editors in a later
 * slice — the registry only records that they exist and where they live.
 */

/** Who or what a setting controls, per docs/design/settings-architecture.md §3. */
export type SettingScope = 'station' | 'defaults' | 'device' | 'account';

export type SettingValueDescriptor =
  | { kind: 'string'; minLength?: number; maxLength?: number; pattern?: string }
  | { kind: 'boolean' }
  | { kind: 'number'; min?: number; max?: number; integer?: boolean }
  | {
      kind: 'enum';
      values: readonly string[];
      /**
       * User-facing words per value (#4390). A value without one renders as
       * itself; stored values never change.
       */
      labels?: Readonly<Record<string, string>>;
    }
  /**
   * Structured objects/arrays. Validated by `schemas/app.schema.json` at
   * save time; the sanitizer accepts any value shape for these keys and
   * lets AJV be the source of truth for their internal structure.
   */
  | { kind: 'composite' };

export interface SettingDefinition<
  K extends keyof AppConfig = keyof AppConfig,
> {
  key: K;
  scope: SettingScope;
  descriptor: SettingValueDescriptor;
  label: string;
  /**
   * One sentence stating the CONSEQUENCE of this setting for the person
   * reading it — what is different about Station because the setting holds
   * the value it holds. It ends with a period, and it is not the label
   * restated as a noun phrase ("Log level" → "Minimum log level" says
   * nothing the label did not).
   *
   * That last part is a WRITING RULE, not a checked one: the shape test can
   * only reject a help string that is EXACTLY its label (normalized), which
   * catches the copy-paste and nothing else. "Minimum log level." would pass
   * it. Review is what enforces the rule; the test is the floor.
   *
   * Required, and `defineSetting` is generic over this interface, so the
   * compiler is the completeness guard: a new setting cannot be registered
   * without one. `description` stays the longer explanation (caveats,
   * defaults, encoding) and is still what `views/settings/registry-row.tsx`
   * renders and what `settings-catalog.ts` searches; `help` is the short
   * consequence sentence a later slice renders beside the control.
   *
   * Governed as user-facing copy by `scripts/noun-consistency-gate.mjs`'s
   * `COPY_FIELD_NAMES`, exactly like `label`/`description`/`placeholder`.
   */
  help: string;
  description: string;
  /**
   * False when this persisted field is an implementation detail rather than
   * a setting a person can meaningfully choose. UI registry consumers must
   * enumerate `USER_FACING_APP_SETTINGS_REGISTRY`, and row renderers also
   * fail closed on this marker.
   */
  userFacing?: false;
  /**
   * Optional input placeholder for the registry-driven row renderer
   * (station#settings-revamp slice 3, `views/settings/registry-row.tsx`) —
   * used instead of a fabricated default when a field has real "absent"
   * behavior that isn't a single number/string worth pre-filling (e.g.
   * `defaultMaxOutputTokens`: absent means "no Station-applied cap", not 0).
   */
  placeholder?: string;
  /**
   * Env var consulted for this setting's effective value when NOTHING is
   * stored — a default, not an override (station#1557).
   *
   * It was called `envOverride` and documented as taking precedence over the
   * stored value. No resolver in Station ever did that: `region`, its only
   * declarer, resolves `agentSpec.region -> config.region -> AWS_REGION ->
   * default` (`src-server/providers/llm/bedrock-region.ts`). The UI believed
   * the declaration rather than the resolver and greyed out the value that
   * was actually in effect.
   *
   * Declaring this means: when the key is absent from the stored config and
   * this var is set, the var is where the effective value comes from — which
   * is what `buildAppConfigProvenance` reports as `source: 'env'`. Do not
   * declare it for a key whose resolver does not consult it.
   */
  envFallback?: string;
  /** Compatibility fallbacks, in order, after a valid canonical environment value. */
  envAliases?: readonly string[];
  secret?: boolean;
  /**
   * `null` is a legitimate STORED value for this key, distinct from absent
   * (e.g. `builtinAgentEngineConnectionId`: absent = re-derived each boot,
   * `null` = explicitly chose Station, sticky). The sanitizer passes `null`
   * through as a value instead of treating it as a clear, and the merge
   * helper persists it instead of deleting the key. Non-nullable keys keep
   * the default semantics: `null` in an update means "clear this field".
   */
  nullable?: true;
  /**
   * True when the persisted file schema requires this key
   * (`schemas/app.schema.json`'s `required`). A PUT that submits `null`/
   * `undefined` for a required key is a violation ("cannot be cleared"),
   * not an accepted clear — see `sanitizeAppConfigUpdate`'s required-key
   * guard below.
   */
  required?: true;
  /**
   * The value Station actually treats this setting as having when it is
   * absent from the loaded config — used only to synthesize `{ source:
   * 'default' }` provenance (`buildAppConfigProvenance`). Deliberately NOT
   * set from `schemas/app.schema.json`'s `"default"` hints blind: each value
   * here is cross-checked against the code that actually reads the field
   * absent, and follows the code where the two disagree (see the comments
   * on `defaultMaxTurns` and `defaultMaxOutputTokens` below for the one
   * case found where they do).
   */
  defaultValue?: unknown;
}

/**
 * A Station name is one printable line: no control, bidirectional or
 * zero-width characters (the ones a device label refuses, so a name cannot be
 * spoofed in a sentence about access), and no leading or trailing space.
 */
const STATION_NAME_UNSAFE =
  '\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff';
const STATION_NAME_PATTERN = `^[^${STATION_NAME_UNSAFE} ](?:[^${STATION_NAME_UNSAFE}]*[^${STATION_NAME_UNSAFE} ])?$`;

function defineSetting<K extends keyof AppConfig>(
  definition: SettingDefinition<K>,
): SettingDefinition<K> {
  return definition;
}

/**
 * One entry per persisted `AppConfig` field. See `INTERNAL_APP_CONFIG_FIELDS`
 * below for the two fields that are deliberately NOT here (runtime-derived,
 * never persisted). The module-level type assertion at the bottom of this
 * file fails to typecheck if a field is added to `AppConfig` without being
 * registered here or listed as internal.
 */
export const APP_SETTINGS_REGISTRY = [
  // --- scope: defaults (workspace-wide fallbacks entities override) ---
  defineSetting({
    key: 'region',
    scope: 'defaults',
    descriptor: { kind: 'string', pattern: '^[a-z]{2}-[a-z]+-[0-9]{1}$' },
    label: 'AWS region',
    help: 'Station picks this AWS region for Bedrock models when an agent does not name its own.',
    description: 'Default AWS region for Bedrock (e.g. us-east-1).',
    envFallback: 'AWS_REGION',
  }),
  defineSetting({
    key: 'defaultModel',
    scope: 'defaults',
    descriptor: { kind: 'string' },
    label: 'Default model',
    help: 'The Station-level fallback uses this model when neither the agent, the project, nor the provider names one.',
    // Was "Default Bedrock model ID for new agents", which named one engine
    // family and one moment. `ProviderService.resolveProviderAndModel` reads
    // this as the LAST step of a chain every managed turn walks, whatever the
    // engine, and `resolveDefaultManagedModelHint` reads it again.
    description:
      'The last step of the model chain: the agent, then the project, then the provider’s own default, then this. Every managed turn that gets this far uses it.',
    required: true,
  }),
  defineSetting({
    key: 'invokeModel',
    scope: 'defaults',
    descriptor: { kind: 'string' },
    label: 'Invoke model',
    help: 'The /invoke endpoint calls tools with this model.',
    description: 'Model used for the /invoke endpoint’s tool calling.',
    required: true,
  }),
  defineSetting({
    key: 'structureModel',
    scope: 'defaults',
    descriptor: { kind: 'string' },
    label: 'Structure model',
    help: 'The /invoke endpoint produces structured output with this model.',
    description: 'Model used for the /invoke endpoint’s structured output.',
    required: true,
  }),
  defineSetting({
    key: 'systemPrompt',
    scope: 'defaults',
    descriptor: { kind: 'string' },
    // "System prompt" retired (station#1543): the rendered control for this
    // same field already reads "Default Agent Instructions"
    // (views/settings/AgentDefaultsSection.tsx) — the registry was carrying a
    // second, divergent name for one setting.
    label: 'Default agent instructions',
    help: 'Station prepends these to prompts it builds, uses them in place of its built-in prompt, and omits them for external engines.',
    description: 'Instructions for prompts built by Station.',
  }),
  defineSetting({
    key: 'templateVariables',
    scope: 'defaults',
    descriptor: { kind: 'composite' },
    label: 'Template variables',
    help: 'Station expands {{key}} in prompts it builds, while external engines receive the authored placeholders.',
    description: 'Custom values for Station-built prompts.',
  }),

  // --- scope: station (controls for this Station instance) ---
  defineSetting({
    key: 'logLevel',
    scope: 'station',
    descriptor: {
      kind: 'enum',
      values: ['trace', 'debug', 'info', 'warn', 'error'],
    },
    label: 'Log level',
    help: 'Station writes server log entries at this severity and above, and drops quieter ones.',
    description: 'Minimum severity Station writes to its server logs.',
  }),
  defineSetting({
    key: 'serverUpdateDownloadPolicy',
    scope: 'station',
    descriptor: {
      kind: 'enum',
      values: UPDATE_DOWNLOAD_POLICIES,
    },
    label: 'Automatic server download',
    help: 'Choose when the server downloads an update.',
    description:
      'Sets the automatic download schedule for a Station service installed from a release archive. Restart or Update when idle applies the downloaded release.',
    defaultValue: DEFAULT_UPDATE_DOWNLOAD_POLICY,
  }),
  defineSetting({
    key: 'keepAwakeWhileAgentsWork',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Keep this computer awake while agents work',
    help: 'Counts chats that are replying, their background tasks and automations, but not a chat that waits for you.',
    description:
      'Your screen can still turn off. Closing the lid still puts it to sleep. On battery, only above 20%.',
    defaultValue: true,
  }),
  defineSetting({
    key: 'lanDiscoveryEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Let nearby devices find this Station',
    help: 'Make this Station name and its local address, or its one HTTPS app address, visible to nearby devices.',
    description:
      'Opt-in DNS-SD publication on reachable local interfaces. Discovery does not grant access; connecting still requires consent and host approval.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'lanListenerEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Accept connections from this Wi-Fi',
    help: 'Let devices on the same network reach this Station over unencrypted HTTP.',
    description:
      'A Station that accepts only local connections also listens on this computer’s private address on the network where it was turned on, and pauses on any other. Traffic is not encrypted. Connecting still requires a pairing code or approval. Only the operator at this computer can turn it on.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'stationName',
    scope: 'station',
    descriptor: {
      kind: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: STATION_NAME_PATTERN,
    },
    label: 'Station name',
    help: 'Every device sees this name for this Station, in the header, the Station page and the list of Stations.',
    description:
      'Shown for this Station on every device that opens it. Absent, it reads as the computer’s name. Only the Station operator can change it.',
  }),
  defineSetting({
    key: 'trustedConsentOrigin',
    scope: 'station',
    envFallback: 'STATION_TRUSTED_CONSENT_ORIGIN',
    descriptor: { kind: 'string' },
    label: 'Approval HTTPS origin',
    help: 'Leave empty for automatic discovery or enter an exact HTTPS DNS origin.',
    description:
      'Persisted approval origin for dynamic route publications. The environment setting remains a legacy fallback. Selecting an origin does not configure HTTPS or grant access.',
    defaultValue: '',
  }),
  defineSetting({
    key: 'telemetryTier',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Telemetry tiers',
    help: 'Choose Off, Lite aggregates, or acknowledged Full events independently for each publisher.',
    description:
      'Per-publisher consent. An absent choice shows Lite for Kontour and operator, but nothing is sent until a choice is confirmed, and daily reports cover only the days after it. DO_NOT_TRACK forces Off. Full also requires the current disclosure.',
    defaultValue: { kontour: 'lite', operator: 'lite' },
  }),
  defineSetting({
    key: 'publicTelemetryRegistries',
    scope: 'station',
    descriptor: { kind: 'composite' },
    userFacing: false,
    label: 'Public telemetry registries',
    help: 'Classify public catalog source keys; signature verification is also required.',
    description:
      'Only these public registries may supply publisher telemetry declarations.',
  }),
  defineSetting({
    key: 'telemetryPublisherPolicy',
    scope: 'station',
    descriptor: { kind: 'composite' },
    userFacing: false,
    label: 'Telemetry publisher defaults',
    help: 'Lower a publisher default; user choices take precedence and Full is never a default.',
    description:
      'Operator policy for publisher defaults. Distribution manifests will use the same resolver.',
  }),
  defineSetting({
    key: 'telemetryEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    userFacing: false,
    label: 'Legacy usage telemetry',
    help: 'Legacy input migrates to per-publisher telemetry tiers when the configuration is loaded.',
    description:
      'Deprecated compatibility input: false becomes Off; true becomes Full only with a current disclosure, otherwise Lite.',
    defaultValue: true,
    envFallback: 'STATION_PRODUCT_TELEMETRY_ENABLED',
    envAliases: ['STATION_TELEMETRY_ENABLED'],
  }),
  defineSetting({
    key: 'productTelemetryEndpoint',
    scope: 'station',
    descriptor: {
      kind: 'string',
      maxLength: 2048,
      pattern: '^https?://[^\\s?#@]+$',
    },
    label: 'Product receiver address',
    help: 'Station sends disclosed product observations to this full POST address.',
    description:
      'A saved address takes precedence over the product environment destination. No address is configured by default. Saving does not acknowledge disclosure or configure the OTel collector.',
    envFallback: 'STATION_PRODUCT_TELEMETRY_ENDPOINT',
    envAliases: ['STATION_TELEMETRY_ENDPOINT'],
  }),
  defineSetting({
    key: 'productTelemetryKeyRef',
    scope: 'station',
    descriptor: {
      kind: 'string',
      maxLength: 64,
      pattern: '^[a-z][a-z0-9-]{0,63}$',
    },
    label: 'Product receiver key reference',
    help: 'Station resolves this instance secret binding for the configured product receiver.',
    description:
      'Enter a SecretBinding ID, never a key. The binding must grant this exact product destination; missing, revoked, person-owned or ungranted bindings fail without falling back to an environment key.',
  }),
  defineSetting({
    key: 'otelTelemetryEndpoint',
    scope: 'station',
    descriptor: {
      kind: 'string',
      maxLength: 2048,
      pattern: '^https?://[^\\s?#@]+$',
    },
    label: 'Collector address',
    help: 'Station uses this collector for metrics and traces after restart.',
    description:
      'A saved OTLP HTTP base address takes precedence over OTEL_EXPORTER_OTLP_ENDPOINT. Restart activates it. It does not configure product observations or acknowledge disclosure.',
    envFallback: 'OTEL_EXPORTER_OTLP_ENDPOINT',
  }),
  defineSetting({
    key: 'otelTelemetryKeyRef',
    scope: 'station',
    descriptor: {
      kind: 'string',
      maxLength: 64,
      pattern: '^[a-z][a-z0-9-]{0,63}$',
    },
    label: 'Collector key reference',
    help: 'Station resolves this instance secret binding for its collector after restart.',
    description:
      'Enter a SecretBinding ID, never a key. The binding must grant this exact OTLP destination. It does not confer product or person authority; missing or revoked grants fail without environment fallback.',
  }),
  defineSetting({
    key: 'registryUrl',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Registry URL',
    help: 'After a restart, Apps › Discover and the agent and skill catalogues load from here.',
    description:
      'Where Apps › Discover and the agent and skill catalogues load their entries after the next Station restart. Leave empty for the default catalog.',
  }),
  defineSetting({
    key: 'registryTrust',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Registry trust policy',
    help: 'Signing keys a registry must match before Station installs from it.',
    description:
      'Candidate registry signature policy. It becomes authoritative only after configuration is applied.',
  }),
  defineSetting({
    key: 'gitRemote',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Git remote',
    help: 'Not read by anything today; nothing changes when you set it.',
    // Verified 2026-08-03 (station#1840 delivery review, M1): NOTHING reads or
    // writes this key today. The update path (system-update-routes.ts) reads
    // the remote straight off the checkout via `git remote get-url origin`,
    // never from config. The description must not claim behavior nothing
    // implements — say so plainly until a consumer exists.
    description:
      'Not currently used. Update checks read the git remote from the Station checkout itself.',
    // …and why it is not rendered (epic #2144 slice 2): a Settings row for a
    // key nothing reads is a control that persists and does nothing. It stays
    // settable through `station config set`; the row returns with a consumer.
    userFacing: false,
  }),
  defineSetting({
    key: 'terminalShell',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Terminal shell',
    help: 'Terminal sessions Station opens for you start in this shell instead of the host default.',
    description: 'Shell used when Station spawns a terminal session.',
  }),
  // Terminal history retention (#3994). The server reads these through
  // `resolveTerminalRetention`; the defaults below are the values it applies.
  defineSetting({
    key: 'terminalHistoryEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Keep terminal history',
    help: 'New terminals write their output to disk, so it survives a restart.',
    description:
      'When off, new terminals keep only recent output in memory and write nothing to disk.',
    defaultValue: true,
  }),
  defineSetting({
    key: 'terminalHistoryDirectory',
    scope: 'station',
    descriptor: { kind: 'string', maxLength: 4096 },
    label: 'Terminal history location',
    help: 'Terminal history is stored in this directory, and ended terminals’ history moves here.',
    description:
      'Absolute local directory for terminal history. Leave empty for terminal-journals in the Station home.',
    placeholder: '<Station home>/terminal-journals',
  }),
  defineSetting({
    key: 'terminalHistoryMaxAgeDays',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, max: 3650, integer: true },
    label: 'Terminal history maximum age',
    help: 'History of terminals that ended more than this many days ago is deleted.',
    description: 'Days to keep the history of an ended terminal, 1 to 3650.',
    defaultValue: 30,
  }),
  defineSetting({
    key: 'terminalHistoryMaxTerminalMiB',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, max: 1024, integer: true },
    label: 'Maximum history per terminal',
    help: 'Each terminal keeps at most this many MiB of history; the oldest output goes first.',
    description: 'MiB of history each terminal keeps, from 1 MiB to 1 GiB.',
    defaultValue: 16,
  }),
  defineSetting({
    key: 'terminalHistoryMaxTotalMiB',
    scope: 'station',
    descriptor: { kind: 'number', min: 16, max: 1048576, integer: true },
    label: 'Maximum total history',
    help: 'All terminals together keep at most this many MiB; the oldest ended terminals go first.',
    description:
      'MiB of history all terminals keep together, from 16 MiB to 1 TiB, and at least the per-terminal maximum.',
    defaultValue: 1024,
  }),
  defineSetting({
    key: 'mobileDeviceHubUrl',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Device helper URL',
    help: 'After a restart, Station lists this machine’s simulators and emulators through the device helper at this address.',
    description:
      'HTTP address of the local device helper Station uses to list and capture simulators and emulators after the next Station restart. Loopback addresses on a high port only — http://127.0.0.1:<port>, and not port 3000 or 3141. Leave empty when no helper runs on this machine.',
    placeholder: 'http://127.0.0.1:<port>',
    envFallback: 'STATION_MOBILE_DEVICE_HUB_URL',
  }),
  defineSetting({
    key: 'androidSdkPath',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Android SDK location',
    help: 'Station lists and starts Android emulators with the SDK in this folder, and a change applies without restarting Station.',
    description:
      'Absolute path of the Android SDK folder Station uses to list and start Android emulators on this machine. Leave empty to use ANDROID_HOME, then ANDROID_SDK_ROOT, then Android Studio’s default location. A change applies to the next device action; a device helper serving an open device switches once no device is open.',
    placeholder: '~/Android/Sdk',
  }),
  defineSetting({
    key: 'javaHomePath',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Java location',
    help: 'Android’s SDK tools run on the Java in this folder, and a change applies without restarting Station.',
    description:
      'Absolute path of a Java installation folder (a JAVA_HOME) for Android’s SDK tools, which Station needs to list Android emulators. Leave empty to use JAVA_HOME, then a java on PATH, then Android Studio’s bundled Java, then system JDKs. A change applies to the next device action; a device helper serving an open device switches once no device is open.',
    placeholder: '/path/to/jdk',
  }),
  defineSetting({
    key: 'disableDefaultSkillRegistries',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Disable default skill registries',
    help: 'After a restart, only the skill registries you add yourself appear, and Station’s built-in catalogs are skipped.',
    description:
      'Skip Station’s built-in skill catalogs after the next Station restart so only registries you add yourself appear.',
  }),
  defineSetting({
    key: 'reviewGuidesEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Review guides',
    help: 'Allow AI-written tours of pull requests on this server.',
    description:
      'Enable shared, head-bound pull request guides. Generation sends the change to the configured model.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'reviewGuideModel',
    scope: 'station',
    descriptor: { kind: 'string', maxLength: 255 },
    label: 'Review guide model',
    help: 'Choose the model that writes pull request guides.',
    description: 'Uses the structure model when empty.',
  }),
  defineSetting({
    key: 'reviewGuideInstructions',
    scope: 'station',
    descriptor: { kind: 'string', maxLength: 4000 },
    label: 'Review guide instructions',
    help: 'Change the emphasis and reading order of generated guides.',
    description:
      'Preferences cannot change file coverage, excerpt validation, or the guide format.',
  }),
  defineSetting({
    key: 'approvalGuardian',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Approval guardian',
    help: 'A second model screens tool calls that would pause for your approval and clears the safe ones so they run uninterrupted.',
    // Mechanics: src-server/services/approvals/approval-guardian.ts, consumed
    // in agent-hooks.ts. An "allow" verdict skips the human approval pause in
    // BOTH modes; "deny" is blocked only in enforce mode; "defer" (and every
    // failure) falls back to asking the human.
    description:
      'A second model screens tool calls that would otherwise pause and ask for your approval, and clears the safe ones so they run without interrupting you. Off by default: each screening is an extra model call and needs a model configured.',
  }),
  defineSetting({
    key: 'chatServerLogApproval',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Log requests in chat',
    help: 'Agents can ask in their chat to read the server logs, and you approve each request.',
    // Read at each request and again when the owner answers
    // (runtime-routes.ts `requestChatLogRead`). Turning it off ends every
    // session approval and cancels open cards. The unattended
    // `diagnostics-session` grant is a separate path it does not gate.
    description:
      'Let agents ask in chat to read the server logs. Off by default. Log access you grant a chat yourself is separate and unaffected.',
    defaultValue: false,
  }),
  // Retired Feature Previews that became settings on 2026-12-21. Each is
  // read at its consuming branch; `retired-preview-choices.ts` carries a
  // saved preview choice of on into it once at startup.
  defineSetting({
    key: 'codexBoundTools',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Codex browser and device tools',
    help: 'New Codex Sessions can use Station browser and device tools, and get Station Control on the same channel.',
    // Read at each Codex Session start (station-runtime.ts `codexAdapter`).
    description:
      'Let new Codex Sessions use authorized browser and device tools through a bound channel. Off by default: Station Control then also travels there, adding about 110 KB of tool definitions to each thread, and pages and devices can show private data. Changing it applies to new Sessions.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'durableStationAgent',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Resume agent turns after a crash',
    help: 'Station Agent text turns keep running after a disconnect and resume their recorded steps after a restart.',
    // Read when a Station Agent turn starts and at restart recovery
    // (runtime-initialize.ts `durableAgentPreview`).
    description:
      'Keep Station Agent text turns running after a client disconnects and resume recorded model and tool steps after a restart. Off by default: every step is written to private storage, which can add latency, and a resumed turn can spend credits by itself. Stop still cancels.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'peerDelegationRecovery',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Remote delegation recovery',
    help: 'Requests sent to a paired Station are tracked, and an accepted result is recovered after a restart.',
    // Read at each tracked request and recovery (runtime-routes.ts).
    description:
      'Record portable requests sent to a paired Station, show retained attempts on the calling Task, and recover the accepted result after a restart. Off by default: delivering a recovered result can wake the calling Agent and spend model credits. Turning it off stops new tracking; existing attempts can still recover.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'fleetConsumerProbes',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Check fleet models before use',
    help: 'Station sends a test request to a model another Station contributes before routing work to it.',
    // Read before each fleet routing decision (station-runtime.ts `fleetProbes`).
    description:
      'Send a test request to a model another Station contributes before routing work to it. Off by default: each check can spend a completion on that Station.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'dynamicRoutePublications',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Dynamic HTTPS routes',
    help: 'Station finds its Tailscale app and approval addresses live and names the app address in Nearby discovery.',
    // Read at each route resolution (station-runtime.ts `RoutePublications`).
    description:
      'Discover this Station’s private Tailscale app and approval addresses live, configure an approval address without restarting, and include the app address in Nearby Stations discovery. Off by default: Nearby can then share the tailnet name with the local network. It does not set up Serve or grant access.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'localV1Gateway',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Local API gateway',
    help: 'Clients on this computer with an inference credential can call your configured models in OpenAI or Anthropic format.',
    // Read at each gateway request (routes/inference/local-v1-gateway.ts).
    description:
      'Serve configured model routes to clients on this computer that hold an inference-scoped credential. Off by default: requests can spend provider credits.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'memberPasskeys',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Member passkeys',
    help: 'Invited people with Station accounts can create an account, sign in and recover with a passkey.',
    // Read on every passkey request and sign-in page load
    // (services/identity/local-account-runtime.ts).
    description:
      'Let invited people using Station accounts create an account, sign in and recover with passkeys at the configured sign-in address. Off by default. Changing that address’s hostname orphans passkeys, and turning this off keeps stored passkeys but they cannot sign in.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'pinnedLocalHost',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Private connection for the Station app',
    // Stays an early version in the first Stable (off by default): the first
    // line says so; the technical part is the description, behind Details.
    help: 'Early version: after you remove this app under Devices, you have to connect it again from scratch.',
    // Read at every listener check (every 5 s) and every request on it
    // (services/connections/pinned-host-listener.ts, composed in
    // station-runtime.ts). Replaced the `pinned-local-host` Feature Preview.
    description:
      'The Station app and CLI on this computer connect over an encrypted listener that proves it is this Station and accepts connections from this computer only. Off by default. Uses one more local port. Once turned on, turning it off blocks new sign-ins through station open.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'pluginToolGateway',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Plugin tools for external engines',
    help: 'Codex, OpenCode, Claude and other compatible engines can call an installed Agent’s approved plugin tools.',
    // Read at each gateway resolution and call (station-runtime.ts
    // `pluginGatewayEnabled`).
    description:
      'Let an installed Agent use its plugin’s tools approved for unattended use from Codex, OpenCode, Claude and other compatible engines. Off by default: tools can run plugin code or contact outside services. A change applies to new Sessions; turning it off blocks further calls.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'storageSizeSamples',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Daily database size samples',
    help: 'Station records database sizes once a day so the storage report can show growth.',
    // Read at each hourly sampler tick and before each write
    // (services/infra/storage-report.ts `scheduleStorageSamples`).
    description:
      'Record this Station’s database sizes once a day so Diagnostics can show growth. Off by default: each sample scans the databases in the background and can briefly increase disk activity. The storage report itself is always available.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'stationDefaultTools',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Station tools in chats',
    help: 'New chats you start get Station tools to find, read, fork and settle chats and delegate work.',
    // Read at each session start and resolution (runtime-initialize.ts
    // `stationDefaultToolsEnabled`) and by an Agent's Station tools row.
    // Replaced the `station-default-tools` preview (#6067); never offered on
    // a hosted Station.
    description:
      'Give each new chat you start a small set of Station tools, on any Agent and engine. Each acts with your access, and delegated work can spend model credits. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'mcpUiHost',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'MCP UI host',
    help: 'Tools that ship their own interface display it in chat inside a sandboxed frame instead of a plain unsupported notice.',
    // The MCP Apps host (docs/design/mcp-ui-host.md). Off makes a
    // successfully-resolved MCP UI fall back to the inert "unsupported" state.
    description:
      'Let tools that ship their own interface display it in chat, inside a sandboxed frame. Turn off to show a plain "unsupported" notice instead.',
    // Confirmed against MCPToolUIFrame.tsx: `config?.mcpUiHost !== false`.
    defaultValue: true,
  }),
  defineSetting({
    key: 'surfaceTrustFromVeritasEvidence',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Surface trust from Veritas evidence',
    help: 'A project’s Trust panel fills in from the newest Veritas evidence record in its workspace.',
    description:
      'Fill in a project’s Trust panel from the newest Veritas evidence record in its workspace. Turn off to leave those evidence records out of Trust.',
    // Confirmed against runtime-routes.ts: `... !== false`.
    defaultValue: true,
  }),
  defineSetting({
    key: 'attachedSessionsOutsideProjects',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Conversations outside projects',
    help: 'Activity lists Claude Code and Codex conversations on this machine whose folder is in no project, under No project.',
    description:
      'List Claude Code and Codex conversations on this machine whose folder belongs to no project, under No project in Activity. Off by default. Station copies what it reads into its own history and search. Turn off to stop reading them; conversations already read stay listed.',
    // Confirmed against attached-session-follow-service.ts:
    // `attachedSessionsOutsideProjectsEnabled` reads `=== true`.
    defaultValue: false,
  }),
  defineSetting({
    key: 'conversationRetention',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Archive older conversations',
    help: 'Moves older settled conversations into a local archive while Station is idle, where they stay readable.',
    // Read before every pass of the retention job (runtime-routes.ts
    // `startConversationRetention`); personal Stations only.
    description:
      'Move settled conversations past the retention window (30 days unless the host sets another) into a local archive on this Station while it is idle. Uses disk space; compaction briefly increases disk activity. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'desktopNearbyDiscovery',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Desktop nearby discovery',
    help: 'A connected Windows or macOS desktop app can look for Stations on your local network when you connect a Station.',
    // Read on every `/api/feature-previews/desktop-nearby/admission` request
    // (feature-previews.ts); the desktop app asks when its Stations dialog
    // or Connect a Station opens.
    description:
      'Let a connected Windows or macOS desktop app look for Stations on the local network for a few seconds when you connect a Station. Results still need pairing. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'knowledgeStores',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Past conversations in Knowledge',
    help: 'After a restart, adds past conversations on this Station to Knowledge, searchable after a reindex; turning it off later does not remove them.',
    // Read once at personal startup (ensureConversationKnowledgeRoot); hosted
    // startup skips it. Indexing is a separate operator-run rebuild, and
    // DELETE /api/knowledge/roots refuses this root, so off cannot remove it.
    description:
      'Adds past conversations on this Station to Knowledge as a read-only source. They become searchable after a Knowledge reindex, which needs an embedding connection and the Station operator. Off by default because conversation history is personal. Applies after a restart. Turning it off does not remove the source. No effect on a hosted Station.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'workspaceCheckpoints',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Workspace checkpoints',
    help: 'After a restart, Station snapshots the session project’s directory in git each turn so later turns can be compared or recovered.',
    // station#2802: capture is wired through
    // wireTurnCheckpointCaptureWhenEnabled (turn-checkpoint-capture.ts) and
    // reads this at boot wiring time — a flip applies after a Station
    // restart, which the description states so the toggle cannot claim
    // immediacy it does not have. Off means NO event-bus subscription: no
    // git calls, no index writes, no .git growth.
    description:
      'Snapshot the session project’s working directory in git at the start and end of every turn, so later turns can be compared or recovered. Off by default: each snapshot is pinned in the project’s .git for 90 days, so turning this on spends disk in every project you chat in. Applies after a restart. Inspect and reclaim with `station checkpoints status` / `station checkpoints prune`.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'usageLimitAutoResume',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Resume after usage limits',
    help: 'When Claude Code or Codex stops on a usage limit with a known reset time, Station sends the stopped turn again after the limit resets.',
    // #3157: read by SessionRecoveryCoordinator when a resume is due
    // (`autoResume`, wired in runtime-initialize.ts), so a flip applies to
    // stops already waiting. Credential-profile failover has its own policy.
    description:
      'Send a Claude Code or Codex turn that stopped on a usage limit again once the limit resets, in the same session. Off by default: each resume spends quota while you are away. With it off, the conversation still shows when the limit resets. Resets more than a day away, or unknown, always wait for you.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'claudeArtifactsEnabled',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Claude Code artifacts',
    help: 'Claude Code sessions can publish HTML and Markdown files as shareable Claude artifact pages.',
    // Read at each Claude session start (station-runtime.ts `getArtifactsEnabled`
    // → claude-adapter.ts `buildOptions`), which sets CLAUDE_CODE_ARTIFACT to
    // 1 or 0; running sessions keep the value they started with.
    description:
      'Turn on the Artifact tool for new Claude Code sessions. It publishes pages to claude.ai and needs a claude.ai subscription login; API-key, Bedrock and Vertex logins do not get it.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'promptSuggestions',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Suggest next prompt',
    help: 'Insert or send a suggested follow-up in chat.',
    description:
      'Show a follow-up in the empty message box. New Claude Code and Codex sessions may use extra quota. Restart Claude Code sessions to stop these requests.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'chatHostImages',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Chat images from the host',
    help: 'Replies show images an agent saves on this Station, on every device.',
    // Graduated from the `chat-host-images` preview. Read at each engine
    // start (session TMPDIR) and each settled turn (capture) through
    // `ChatHostImagesSetting` (chat-host-images-setting.ts), which reads an
    // absent key as the home's saved preview choice, else on.
    description:
      'When a reply finishes, Station copies the images it names (PNG, JPEG, GIF or WebP, up to 5 of 512 KiB each, from the chat’s folder or its own temporary folder) into the chat. Turning it off stops new copies and the per-chat temporary folders; copies already made stay.',
    defaultValue: true,
  }),
  // Six settings that replaced default-off Feature Previews retired on
  // 2026-12-21. Each starts work or polls with nobody present, so each is
  // off by default and operator-only (`STATION_SAFETY_KEYS`). Read at each
  // use through `BooleanSettingSwitch` (boolean-setting-switch.ts), which
  // reads absent as off; startup carries a saved preview on choice here once
  // (`liftRetiredPreviewChoices`).
  defineSetting({
    key: 'continueUnattendedAfterRestart',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Continue unattended work after restart',
    help: 'After a restart, continue Task and delegated turns it cut off, once each.',
    description:
      'Starts an agent turn per interrupted turn on its own, oldest Task first. Never your own chats, Automations, or done, canceled or blocked Tasks. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'coordinatorChat',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Coordinator chat',
    help: 'Let people make one chat their personal agent, woken when their work needs them.',
    description:
      'Each wake is a model call, and opted-in Task supervision can queue turns. Turning it off keeps each chosen chat and its notes; nothing is woken. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'projectSchedules',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Project schedules',
    help: 'Run Project schedules, each run starting a new Task in its Project.',
    description:
      'Each run starts an agent and can spend model credits. Turning it off holds every Project schedule: none runs and Run now is refused. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'githubAutomationObservations',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'GitHub automation observations',
    help: 'Watch GitHub sources for workflow runs, issues and pull requests, and accept signed GitHub webhooks.',
    description:
      'Uses GitHub API requests and bounded private delivery storage, and starts no agents. Turning it off stops new observations and webhook deliveries; history stays. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'githubAutomationTasks',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'GitHub automation Tasks',
    help: 'Let GitHub automations start Tasks or write in a chat, and let agents wait for pull requests and workflow runs.',
    description:
      'Early version. A rule’s message waits until you’re done in that chat. You can’t see or stop a single watch yet; turning this off pauses them all, and saved watches stay. Each start can spend model tokens under the rule’s budget. Turning it off also holds matching rules and stops stepped runs that are waiting. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'isolatedGitHubRepairs',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Isolated GitHub repairs',
    help: 'Run granted GitHub repairs in Docker and keep each proposal for review.',
    description:
      'Can spend provider credits. Draft pull requests need a separate single-use grant, and turning this off ends unused ones. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'privateMemory',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Private memory',
    help: 'Station keeps memories from your chats for you to check, and new chats start with what you confirmed.',
    // Replaced the `private-memory` preview; read at each memory route, each
    // proposal and each brief (runtime-routes.ts `memoryEnabled`).
    description:
      'Collected memories cannot be deleted yet; rejecting one keeps its text. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'pullRequestAgentFeedback',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Pull request agent feedback',
    help: 'Station checks pull requests chats and Tasks keep, and can tell their agents what needs fixing.',
    // Replaced the `pull-request-agent-feedback`, `pull-request-head-review`
    // and `settle-when-done` previews. Read at each use
    // (runtime-pull-request-feedback.ts `enabled`) through the synchronous
    // app config; absent is off.
    description:
      'Checks GitHub every few minutes with this Station’s gh login. Messages and head reviews can use model credits. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'taskTrackerFollowUps',
    scope: 'station',
    descriptor: { kind: 'boolean' },
    label: 'Task tracker follow-ups',
    help: 'Station records new GitHub comments, reviews and checks in tracker-backed Task briefs.',
    // Replaced the `task-tracker-follow-ups` preview. Read on each poll and
    // each lead wake (task-follow-up-poller.ts); absent is off.
    description:
      'Reads GitHub every five minutes with this Station’s gh login, and can wake the Task’s lead. Off by default.',
    defaultValue: false,
  }),
  defineSetting({
    key: 'distributionProfile',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Layout sources',
    help: 'After its next restart, Station offers projects only the layout sources named here.',
    description:
      'Controls which layouts Station offers to projects after its next restart. Standard offers built-in layouts and locally installed plugin layouts; Minimal offers no layout sources. This is application configuration, not build or distribution, and does not set the Registry URL.',
  }),
  defineSetting({
    key: 'defaultMaxTurns',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, integer: true },
    label: 'Default max turns',
    help: 'Set the fallback step limit for supported runs on Station’s own engine, while external engines use their own limits.',
    description:
      'Fallback step limit for supported runs on Station’s own engine.',
    // `resolveMaxSteps` (src-server/constants.ts) falls through
    // `defaultMaxTurns || DEFAULT_MAX_STEPS` — the code's real absent-value
    // behavior is 200, not the file schema's stale documented "default": 10
    // (schemas/app.schema.json corrected to match in this same slice).
    defaultValue: 200,
  }),
  defineSetting({
    key: 'checkoutStaleAfterCommits',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, integer: true },
    label: 'Stale checkout after commits',
    help: 'The stale checkout warning appears once a Project’s checkout is this many commits behind its upstream.',
    description:
      'Commits behind its upstream branch at which a Project’s checkout reads as stale. Used by the Stale checkout warning preview.',
    // `resolveProjectCheckoutStaleThresholds` falls through to
    // DEFAULT_CHECKOUT_STALE_AFTER_COMMITS.
    defaultValue: 50,
  }),
  defineSetting({
    key: 'checkoutStaleAfterDays',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, integer: true },
    label: 'Stale checkout after days',
    help: 'The stale checkout warning appears once a Project’s checkout has lacked an upstream commit, or gone unfetched, this many days.',
    description:
      'Days a Project’s checkout may lack a commit on its upstream branch, or go without a fetch, before it reads as stale. Used by the Stale checkout warning preview.',
    // `resolveProjectCheckoutStaleThresholds` falls through to
    // DEFAULT_CHECKOUT_STALE_AFTER_DAYS.
    defaultValue: 3,
  }),
  defineSetting({
    key: 'defaultMaxOutputTokens',
    scope: 'station',
    descriptor: { kind: 'number', min: 1, integer: true },
    label: 'Default max output tokens',
    help: 'A model may produce at most this many tokens in one response, and empty means the model’s own limit applies.',
    description:
      'Cap on the tokens a model may produce in one response. Leave empty to use each model’s own limit.',
    placeholder: 'no cap',
    // Deliberately no `defaultValue`: every consumer (framework-model-factory.ts,
    // voltagent-adapter.ts) passes `spec.guardrails?.maxTokens ??
    // appConfig.defaultMaxOutputTokens` straight into the model constructor
    // with no secondary source — absent means "no Station-applied cap",
    // deferring to the underlying model's own default, not a fixed number.
    // The file schema's documented "default": 16384 is aspirational, not
    // enforced by any code path; left as-is (informational) rather than
    // corrected, since there is no single number to correct it to.
  }),
  defineSetting({
    key: 'defaultChatFontSize',
    scope: 'station',
    descriptor: { kind: 'number', min: 10, max: 24 },
    label: 'Default chat font size',
    help: 'Chat messages render at this size on devices that have not chosen their own.',
    description: 'Default font size for chat messages, in pixels.',
    // Confirmed against ChatDock.tsx: `appConfig?.defaultChatFontSize ??
    // CONFIG_DEFAULTS.defaultChatFontSize` (14).
    defaultValue: 14,
  }),
  defineSetting({
    key: 'titleModel',
    scope: 'station',
    descriptor: { kind: 'string', maxLength: 255 },
    label: 'Chat title model',
    help: 'Choose the model that names a chat after its first reply.',
    // #4266: read by `resolveTitleModel` (chat-title-generation.ts).
    description:
      'When empty, no model sees the chat and it is named from its first message.',
  }),
  defineSetting({
    key: 'defaultWorkspaceIsolation',
    scope: 'station',
    descriptor: { kind: 'enum', values: ['shared', 'worktree'] },
    label: 'New chat workspace',
    help: 'New chats in a project that names no workspace of its own run in this one.',
    // Station scope, not `defaults`: `defaults`'s own registry test pins an
    // exact six-key list, and that list is the documented override chain
    // (default -> project -> agent -> per-invocation). This is a control for
    // the instance with ONE overrider, so it sits with the other instance
    // controls. Resolution order and the reason it is shared:
    // `resolveWorkspaceIsolationMode` in `workspace-isolation.ts`.
    description:
      'Shared runs every chat in the project’s own checkout. Worktree gives each chat its own git worktree, which needs the project’s working directory to be a git repository — a chat that cannot get one fails to start rather than quietly sharing.',
    // Confirmed against execution-target-resolver.ts and
    // workspace-pane-host-admission.ts: both fall through to 'shared'.
    defaultValue: 'shared',
  }),
  defineSetting({
    key: 'noProjectChatFolder',
    scope: 'station',
    // `NO_PROJECT_CHAT_FOLDERS` in `config.ts`, restated as a literal for the
    // schema-parity test (see defaultApprovalMode below).
    descriptor: {
      kind: 'enum',
      values: ['private', 'home'],
      labels: { private: 'Private folder', home: 'Home folder' },
    },
    label: 'Chats without a project',
    help: 'A new chat with no project runs in a private folder of its own, or in your home folder.',
    // #4389: read by `OrchestrationService` at a new conversation's first
    // start (`no-project-chat-folder.ts`); a chat that already ran keeps its
    // folder.
    description:
      'Private folder gives each new chat its own folder in Station’s data. Existing chats keep their folder. A sandboxed Codex chat never runs in the home folder.',
    defaultValue: 'private',
  }),
  defineSetting({
    key: 'defaultApprovalMode',
    scope: 'station',
    // The canonical list is `APPROVAL_MODES` in `provider.ts`; it is restated
    // here rather than imported because a descriptor's `values` must be a
    // literal the schema-parity test can compare against
    // `schemas/app.schema.json`'s enum. Keep the two in step with that list.
    descriptor: {
      kind: 'enum',
      values: ['connection-default', 'ask', 'auto', 'never'],
      // The same words as the composer's approval picker
      // (`APPROVAL_MODE_OPTIONS`), never the raw ids (#4390).
      labels: {
        'connection-default': 'Default',
        ask: 'Ask first',
        auto: 'Auto',
        never: 'Full access',
      },
    },
    label: 'Default approval mode',
    help: 'New chats start in this approval posture unless the chat or its Agent names its own.',
    // Kept to the row's own promise. The mechanism (#2436: the server applies
    // it at a session start, below the chat's own pick and the Agent's
    // default, and never to a running session) is in
    // `AppConfig.defaultApprovalMode`'s docblock and in `approval-posture.ts`;
    // a settings row is not the place to teach it (round 4 N2: this
    // description had grown to 833 characters against a median of 110).
    description:
      'Applied when any session starts, including unattended ones (webhooks, Discord, scheduled jobs, delegations), never to a session already running. Full access turns off approval prompts where the engine allows it; a start without a full-access grant, such as a webhook, still runs inside Station’s workspace confinement. Chats on Station’s own engine, and engines without an approval knob, ignore it.',
    // `'connection-default'` IS the honest fallback, not a placeholder for
    // one: `adapterDefaultApprovalMode` returns undefined for every engine
    // (station#1950 — Station no longer guesses Ask/Never), so "defer to the
    // connection" is exactly what Station does with nothing stored. Declaring
    // it keeps the generic enum row rendering the value that is in force
    // instead of an empty select that reads as the first option by accident.
    defaultValue: 'connection-default',
  }),
  defineSetting({
    key: 'projectParallelWriterPolicies',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Parallel writer policies',
    help: 'Choose what happens when a delegated writer starts in a busy Project folder.',
    description:
      'Set the policy by Project slug. Station isolates a second writer by default and refuses when it cannot provision a worktree.',
    defaultValue: {},
  }),
  defineSetting({
    key: 'modelConnectionFallbacks',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Provider fallback order',
    help: 'Choose the providers to try after a retryable refusal.',
    description:
      'Ordered fallback providers for each primary provider, tried after a retryable refusal.',
    userFacing: false,
  }),
  defineSetting({
    key: 'providerAllowanceReceipts',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Provider allowance choices',
    help: 'Choose whether to show provider allowance on each engine account page.',
    description:
      'Controls which accounts may show allowance read from the provider’s undocumented endpoint after the operator accepts the notice.',
    userFacing: false,
  }),
  defineSetting({
    key: 'confinedNetwork',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Confined session network',
    help: 'Restricted, confined sessions reach their model endpoint and the hosts you allow through Station’s broker; their other connections are blocked and reported.',
    // #4769: read at each start that requires confinement
    // (orchestration-service `withConfinement`); the operator's own `host`
    // sessions are never confined. Enforced by the egress broker and the
    // Seatbelt profile; a mechanism that cannot restrict the network
    // (bubblewrap, Codex's sandbox) refuses such a start by name.
    description:
      'Open by default. Restricted applies only to sessions Station confines (full-access sessions started by someone other than you, on macOS): they reach the engine’s own model endpoint and the listed hosts, through Station’s broker. Station refuses the start if the sandbox or network restriction is unavailable. Linux and Codex cannot enforce this network restriction. Sessions at Auto or Ask, and your own sessions, are not confined, and their network is not restricted at all.',
    defaultValue: { mode: 'full' },
  }),
  defineSetting({
    key: 'runtime',
    scope: 'station',
    descriptor: { kind: 'enum', values: ['voltagent', 'strands'] },
    // Persisted for development boot selection, but the framework underneath
    // Station's engine is not a product choice or capability. Keep maintainer
    // copy because internal config/provenance diagnostics may name the field;
    // renderers fail closed on `userFacing: false` below.
    label: 'Station engine framework (internal)',
    help: 'An implementation detail of Station’s engine, not a product choice you need to make.',
    description:
      "Implementation framework used by Station's engine; not a user-facing product setting.",
    userFacing: false,
    // Confirmed against runtime-initialize.ts / system-status-routes.ts:
    // `appConfig.runtime || 'voltagent'`.
    defaultValue: 'voltagent',
  }),
  defineSetting({
    key: 'defaultLLMProvider',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Default provider',
    help: 'Model options resolve through this provider when nothing closer names one.',
    description: 'Default provider used to resolve LLM model options.',
  }),
  defineSetting({
    key: 'defaultEmbeddingProvider',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Default embedding provider',
    help: 'Not read by anything today; nothing changes when you set it.',
    // station#3239: typed and settable, but no project-creation path reads
    // it today — setting this has no effect until a consumer exists.
    description: 'Not currently applied. No project-creation path reads it.',
    // …and why it is not rendered (epic #2144 slice 2): a Settings row for a
    // key nothing reads is a control that persists and does nothing. It stays
    // settable through `station config set`; the row returns with a consumer.
    userFacing: false,
  }),
  defineSetting({
    key: 'defaultEmbeddingModel',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Default embedding model',
    help: 'Not read by anything today; nothing changes when you set it.',
    // station#3239: same gap as `defaultEmbeddingProvider` — typed, never read.
    description: 'Not currently applied. No project-creation path reads it.',
    // …and why it is not rendered (epic #2144 slice 2): a Settings row for a
    // key nothing reads is a control that persists and does nothing. It stays
    // settable through `station config set`; the row returns with a consumer.
    userFacing: false,
  }),
  defineSetting({
    key: 'defaultVectorDbProvider',
    scope: 'station',
    descriptor: { kind: 'string' },
    label: 'Default vector DB provider',
    help: 'Not read by anything today; nothing changes when you set it.',
    // station#3239: same gap as `defaultEmbeddingProvider` — typed, never read.
    description: 'Not currently applied. No project-creation path reads it.',
    // …and why it is not rendered (epic #2144 slice 2): a Settings row for a
    // key nothing reads is a control that persists and does nothing. It stays
    // settable through `station config set`; the row returns with a consumer.
    userFacing: false,
  }),
  defineSetting({
    key: 'agentConnections',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Agent connections',
    help: 'The agents named here run on the connection recorded for them instead of the Station default.',
    // Persisted as a map keyed by agent slug.
    description: 'Connection overrides for individual agents.',
  }),
  defineSetting({
    key: 'builtinAgentEngineConnectionId',
    scope: 'station',
    descriptor: { kind: 'string', pattern: CLEAN_ID_PATTERN.source },
    nullable: true,
    label: 'Built-in agent engine',
    help: 'Station’s built-in agents run on the engine you pick here, and keep using it until you change it.',
    // station#1194. Serialized states (see the `nullable` doc above): absent =
    // re-derived each boot; null = explicitly Station, sticky; a connection
    // id = explicitly that engine, sticky. The description says what the
    // setting DOES — the encoding belongs here, not in user-facing copy
    // (station#1840 item 4).
    description:
      'Engine that powers Station’s built-in default agents. Chosen automatically until you pick one here; your choice then sticks until you change it.',
  }),
  defineSetting({
    key: 'fleetContribution',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Fleet contribution',
    help: 'Your inference fleet may use the local providers named here, and nothing else.',
    // station#1398.
    description:
      'Which local providers this Station offers to your inference fleet. Nothing is contributed until you turn this on and name the connections.',
    // No `defaultValue`: absent is not a synthesizable value here, it is the
    // off state itself. `isFleetContributionEnabled` (fleet-contribution.ts)
    // is the single fail-closed read, and it treats absent, `enabled`
    // absent, and any non-`true` value identically.
  }),
  defineSetting({
    key: 'contribution',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Contribution',
    help: 'Each shared space may use only the repos, agents, and providers named for it here.',
    // station#1500. Persisted as a map keyed by scope key; the "fleet" key is
    // NOT read here — fleet contribution is its own setting above.
    description:
      'What this Station offers to each shared space — repos it will run work in, agents it makes available, and providers it contributes. Nothing is offered until you turn this on and name the resources. Fleet contribution is configured separately.',
    // No `defaultValue`, for the same reason `fleetContribution` has none:
    // absent is not a synthesizable value, it is the off state itself.
    // `isContributionEnabled` (contribution.ts) is the single fail-closed read.
  }),
  defineSetting({
    key: 'userProfile',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'About you',
    help: 'Chats run by Station’s own engine include what you said about your role and the detail you want back.',
    // station#2652. Persisted as `{ role?, comfort? }` from the About you row in
    // Settings (it was once a first-run step). The description states the reach honestly: this is
    // read on Station's own engine's turn path only, and no default is
    // assumed when the questions go unanswered.
    description:
      'What you told Station about your role and how much technical detail you want back, added to the context of chats run by Station’s own engine. External engines build their own context, so it has no effect there. Leave it unset and Station adds nothing.',
    // No `defaultValue`: absent is not a synthesizable value here, it is
    // "they did not answer". `buildUserProfileContextBlock` (user-profile.ts)
    // is the single fail-closed read and returns null for absent, empty, and
    // unrecognised values alike.
  }),
  defineSetting({
    key: 'firstRun',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'First run',
    help: 'A record kept for this Station of whether its first run was left undecided, completed or skipped, which Home does not read.',
    // UX audit RT-02/SHELL-12. Persisted as `{ status, completedAt?,
    // skippedAt? }`. It is a compatibility record: the guided first-run
    // chapter it was written for is gone (first run is Home itself), but the
    // stored record and its transition stay so existing homes keep their
    // history. It has no Settings control (see `DEFERRED_COMPOSITE_KEYS`).
    // `PUT /config/app` refuses it outright. The only writer is the dedicated
    // forward-only transition, `POST /config/first-run`, which accepts
    // `{ status: 'skipped' | 'completed' }` and stamps the timestamp itself;
    // `pending` is written once, when a home is created.
    description:
      'Whether this Station\u2019s first run was left undecided, completed or skipped. Kept as a compatibility record; Home no longer runs a guided first run and does not read it. Written only by the dedicated first-run transition (`POST /config/first-run`), never by the general config write; absent means this home predates the record.',
    // No `defaultValue`: absent is not a synthesizable value here, it is
    // "this home predates the field", which is a different state from
    // `pending` — see `AppConfig.firstRun`.
  }),
  defineSetting({
    key: 'newChatDefault',
    scope: 'station',
    descriptor: { kind: 'composite' },
    label: 'Default for new chats',
    help: 'The agent a new chat starts with when nothing closer names one.',
    description:
      'The agent new chats on this Station start with, and whether Station chose the first engine signed in or a person chose it. Written only through POST /config/new-chat-default; absent means Station has not chosen one yet.',
    // Stored, and used when a new chat starts; no page shows or changes it
    // yet, and it is not a Settings row. The generic config write refuses
    // it, so the "recorded once" rule cannot be skipped.
    userFacing: false,
  }),
] as const satisfies readonly SettingDefinition[];

/** Persisted settings that are eligible for registry-driven UI rendering. */
export const USER_FACING_APP_SETTINGS_REGISTRY = APP_SETTINGS_REGISTRY.filter(
  (definition) => definition.userFacing !== false,
);

/**
 * Registered keys for which `null` is a stored value rather than a clear —
 * derived from the registry so the sanitizer and the merge path
 * (`mergeAppConfigUpdate`) can never disagree with the definitions.
 */
export const NULLABLE_APP_CONFIG_KEYS: ReadonlySet<keyof AppConfig> = new Set(
  APP_SETTINGS_REGISTRY.filter(
    (definition) => definition.nullable === true,
  ).map((definition) => definition.key),
);

/**
 * `AppConfig` fields that are runtime-derived and never persisted to
 * `config/app.json` — `GET /config/app` injects them, and
 * `PUT /config/app` must always ignore them (see `sanitizeAppConfigUpdate`
 * below). Fixes a real bug:
 * a client that GETs config (which injects these) and PUTs it back used to
 * persist them.
 */
export const INTERNAL_APP_CONFIG_FIELDS = [
  'mcpUiFrameOrigin',
  'pluginFrameOrigin',
  // #1582 D9: runtime-derived on GET only — the shell this host would try
  // first when `terminalShell` is unset. It is the DEFAULT for a registered
  // setting, never a setting of its own, so it must not be writable.
  'defaultTerminalShell',
] as const satisfies readonly (keyof AppConfig)[];

/**
 * Keys an earlier release could leave in `config/app.json` that are no
 * longer `AppConfig` fields. The loader deletes them on read, so a stale file
 * still loads but neither echoes them from `GET /config/app` nor keeps them
 * on disk. `PUT /config/app` ignores them as unknown keys.
 *
 * `managedChatOrchestration` was the runtime-derived
 * `STATION_FEATURES=managed-chat-orchestration` flag (ADR 0010). ADR 0014
 * recorded it as inert, and it was retired.
 */
export const RETIRED_APP_CONFIG_KEYS = ['managedChatOrchestration'] as const;

type RegisteredKey = (typeof APP_SETTINGS_REGISTRY)[number]['key'];
type InternalKey = (typeof INTERNAL_APP_CONFIG_FIELDS)[number];

type KeysMatch<A extends string, B extends string> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : false
  : false;

/**
 * Compile-time completeness check: if this line fails to typecheck, either
 * `AppConfig` gained a field that isn't registered (or listed as internal)
 * here, or the registry/internal list names a key that no longer exists on
 * `AppConfig`. Keep this assignment — it is the drift guard, not dead code.
 */
const _assertRegistryCoversAppConfig: KeysMatch<
  keyof AppConfig,
  RegisteredKey | InternalKey
> = true;
void _assertRegistryCoversAppConfig;

const REGISTRY_BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  APP_SETTINGS_REGISTRY.map((definition) => [definition.key, definition]),
);
const INTERNAL_FIELD_SET: ReadonlySet<string> = new Set(
  INTERNAL_APP_CONFIG_FIELDS,
);

/**
 * Settings whose writes require a dedicated server check. Generic writers,
 * including offline CLI writes, report the supported entry point.
 */
export const ROUTE_WRITTEN_APP_CONFIG_KEYS = {
  providerAllowanceReceipts:
    'the operator’s engine account page (PUT /config/app)',
  firstRun: 'POST /config/first-run',
  newChatDefault: 'POST /config/new-chat-default',
} as const satisfies Partial<Record<keyof AppConfig, string>>;

/** The refusal for a generic write naming a route-written key, if any. */
export function routeWrittenKeyRefusal(
  updates: Record<string, unknown>,
): string | undefined {
  // `in` rather than `Object.hasOwn`: SDK consumers compile contracts for
  // ES2020. `updates` is a parsed request body or a CLI-built literal.
  const key = Object.keys(ROUTE_WRITTEN_APP_CONFIG_KEYS).find(
    (candidate) => candidate in updates,
  ) as keyof typeof ROUTE_WRITTEN_APP_CONFIG_KEYS | undefined;
  return key
    ? `${key} is written through ${ROUTE_WRITTEN_APP_CONFIG_KEYS[key]}; no settings were saved.`
    : undefined;
}

export interface SanitizeAppConfigUpdateResult {
  accepted: Partial<AppConfig>;
  ignored: Array<{ key: string; reason: 'unknown' | 'runtime-derived' }>;
  violations: Array<{ key: string; message: string }>;
}

/**
 * Splits a raw `PUT /config/app` body into what may be persisted, what was
 * silently dropped (and why), and what is malformed enough to reject the
 * whole request.
 *
 * Lifted here from `src-server/domain/settings-registry-server.ts` in
 * station#settings-revamp slice 6 (docs/design/settings-architecture.md §6,
 * closing #175) — the function only ever touched registry data already
 * defined in this module, so it had no genuine server-only dependency.
 * Moving (not duplicating) it lets `station config set`'s `--offline` path
 * (`packages/cli/src/commands/config.ts`) run the exact same validation the
 * live `PUT /config/app` route runs, instead of a second copy that could
 * silently drift from it. The server module re-exports this unchanged so its
 * existing importers (the route, its tests) don't need to change.
 *
 * - Registered keys are validated against their descriptor. `null`/
 *   `undefined` are accepted as an explicit clear — UNLESS the key is
 *   `required` (the registry-declared mirror of `schemas/app.schema.json`'s
 *   `required` list: `defaultModel`/`invokeModel`/`structureModel`), in
 *   which case clearing it is a violation naming the key, caught here
 *   instead of surfacing as a confusing 400 from AJV deep inside
 *   `saveAppConfigFile`. `composite` values are accepted as-is —
 *   `saveAppConfigFile`'s AJV pass is the structural authority for those.
 * - Keys in `INTERNAL_APP_CONFIG_FIELDS` are runtime-derived and are always
 *   ignored (reason `'runtime-derived'`) — this is what stops a client that
 *   round-trips a `GET /config/app` response (which injects
 *   `mcpUiFrameOrigin`/`pluginFrameOrigin`) from persisting them.
 * - Unknown keys are ignored (reason `'unknown'`), not rejected: earlier
 *   `app.json` files can carry stray keys that prior clients still
 *   round-trip, and rejecting the whole request over them would be a
 *   regression, not a fix.
 */
export function sanitizeAppConfigUpdate(
  updates: Record<string, unknown>,
): SanitizeAppConfigUpdateResult {
  const accepted: Record<string, unknown> = {};
  const ignored: SanitizeAppConfigUpdateResult['ignored'] = [];
  const violations: SanitizeAppConfigUpdateResult['violations'] = [];

  for (const [key, value] of Object.entries(updates)) {
    if (INTERNAL_FIELD_SET.has(key)) {
      ignored.push({ key, reason: 'runtime-derived' });
      continue;
    }

    const definition = REGISTRY_BY_KEY.get(key);
    if (!definition) {
      ignored.push({ key, reason: 'unknown' });
      continue;
    }

    if (value === null || value === undefined) {
      if (definition.required) {
        violations.push({
          key,
          message: `${key}: required — cannot be cleared`,
        });
        continue;
      }
      accepted[key] = value;
      continue;
    }

    const violation = describeDescriptorViolation(
      key,
      definition.descriptor,
      value,
    );
    if (violation) {
      violations.push({ key, message: violation });
      continue;
    }

    if (key === 'templateVariables') {
      const error = templateVariableFormatError(value);
      if (error) {
        violations.push({ key, message: `templateVariables: ${error}` });
        continue;
      }
    }

    accepted[key] = value;
  }

  return { accepted: accepted as Partial<AppConfig>, ignored, violations };
}

/**
 * Whether a raw string would be ACCEPTED as this setting's value.
 *
 * Exported for provenance (station#1557 review round 2): a registered key's
 * `envFallback` supplies the effective value only when the field's own
 * validator would accept it, so a surface that names the environment as the
 * source has to apply the same test the resolver does. Reported live —
 * `AWS_REGION=US-EAST-1` produced a "Set by operator: AWS_REGION" badge for a
 * value the Bedrock resolver discarded as malformed.
 *
 * Strings, enums, and booleans can be judged from a raw string; every
 * other kind returns `false`. "Cannot tell" answers no, because the caller is
 * deciding whether to make a claim.
 */
export function acceptsSettingValue(
  definition: SettingDefinition,
  raw: string,
): boolean {
  // Fails CLOSED for every descriptor a raw string cannot be judged against
  // (round-3 review, M10). `composite` would otherwise return `null` — i.e.
  // accept anything — because its structure is AJV's job at save time, so a
  // future `envFallback` on a composite key would let a surface name an env
  // var holding arbitrary garbage as the source: the exact defect the live
  // boot check found. Numbers cannot be judged from a raw string alone.
  if (definition.descriptor.kind === 'boolean') {
    return [
      '0',
      'false',
      'off',
      'disabled',
      '1',
      'true',
      'on',
      'enabled',
    ].includes(raw.trim().toLowerCase());
  }
  if (
    definition.descriptor.kind !== 'string' &&
    definition.descriptor.kind !== 'enum'
  ) {
    return false;
  }
  return (
    describeDescriptorViolation(
      definition.key as string,
      definition.descriptor,
      raw,
    ) === null
  );
}

function describeDescriptorViolation(
  key: string,
  descriptor: SettingValueDescriptor,
  value: unknown,
): string | null {
  switch (descriptor.kind) {
    case 'string': {
      if (typeof value !== 'string') return `${key}: expected a string`;
      if (
        descriptor.minLength !== undefined &&
        value.length < descriptor.minLength
      ) {
        return `${key}: expected at least ${descriptor.minLength} characters`;
      }
      if (
        descriptor.maxLength !== undefined &&
        value.length > descriptor.maxLength
      ) {
        return `${key}: expected at most ${descriptor.maxLength} characters`;
      }
      if (
        descriptor.pattern !== undefined &&
        !new RegExp(descriptor.pattern).test(value)
      ) {
        return `${key}: expected to match pattern ${descriptor.pattern}`;
      }
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${key}: expected a boolean`;
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) {
        return `${key}: expected a number`;
      }
      if (descriptor.integer && !Number.isInteger(value)) {
        return `${key}: expected an integer`;
      }
      if (descriptor.min !== undefined && value < descriptor.min) {
        return `${key}: expected at least ${descriptor.min}`;
      }
      if (descriptor.max !== undefined && value > descriptor.max) {
        return `${key}: expected at most ${descriptor.max}`;
      }
      return null;
    }
    case 'enum':
      return descriptor.values.includes(value as string)
        ? null
        : `${key}: expected one of ${descriptor.values.join('|')}`;
    case 'composite':
      return null;
    default: {
      const exhaustive: never = descriptor;
      return exhaustive;
    }
  }
}

/**
 * Per-field provenance for `GET /config/app` (station#settings-revamp slice
 * 1, docs/design/settings-architecture.md §4). Moved here in slice 3 so both
 * the server (`src-server/domain/settings-registry-server.ts`, which builds
 * it) and the SDK/UI (`useConfigProvenanceQuery`, `ProvenanceBadge.tsx`,
 * which consume it) share one type instead of each declaring its own copy.
 */
export type SettingProvenanceSource = 'file' | 'env' | 'default' | 'managed';

export interface SettingProvenanceEntry {
  source: SettingProvenanceSource;
  /** Which env var supplied the value, for `source: 'env'` only. */
  envVar?: string;
  /**
   * For `source: 'managed'` only (#4517): whether the machine's managed
   * policy fixes the value (`true`, users cannot change it) or supplies a
   * default because nothing closer chose one (`false`). Precedence is
   * managed lock > project > Station > environment > managed default >
   * built-in default; the entry names whichever of those the value came
   * from, never a value.
   */
  locked?: boolean;
  /** For `source: 'managed'` only: the organization the policy names. */
  organization?: string;
  /** For `source: 'managed'` only: the policy's support link, when it has one. */
  supportUrl?: string;
  /**
   * WHICH stored document the value came from, for `source: 'file'`
   * (#2144 slice 2). `source` names the kind of origin; a Station file and a
   * project record are both files, and before this field a surface could not
   * tell them apart.
   *
   * Optional, and deliberately so: `SettingProvenanceSource` stays
   * byte-compatible, an entry without it means exactly what it meant before
   * (this Station's `config/app.json`), and a reader that ignores it is not
   * wrong — only less specific. `GET /config/app` emits it only when it was
   * asked about a project; an unscoped read has no project to attribute
   * anything to and must not guess one.
   *
   * `'device'` is declared for the device registry's eventual use and is not
   * emitted by any server path today — device settings never reach the
   * server.
   */
  scope?: 'station' | 'project' | 'device';
}
