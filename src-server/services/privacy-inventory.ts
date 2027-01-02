import type { STATION_DAILY_FIELDS } from '@kontourai/station-contracts/product-telemetry';
import { DETAILED_EVENT_WORDS } from '@kontourai/station-contracts/product-telemetry';
import { USAGE_TELEMETRY_EVENTS } from './usage-telemetry-inventory.js';

type StoreDataType =
  | 'Audio Data'
  | 'Device ID'
  | 'Other User Content'
  | 'Other Usage Data'
  | 'Performance and Diagnostics'
  | 'Photos or Videos'
  | 'Emails or Text Messages'
  | 'User ID'
  | 'Name'
  | 'Email Address';

export type PrivacyInventoryEntry = {
  id: string;
  /** Apple's category; it also names the row in the policy. */
  storeDataType: StoreDataType;
  /** Google's own names, and whether people can use the app without it. */
  play: {
    dataType: string;
    collection: 'Required' | 'Optional' | 'Not collected';
  };
  // Keep both values representable; declarations must not be fixed by the type.
  linkedToIdentity: boolean;
  usedForTracking: boolean;
  purpose: 'Analytics' | 'App Functionality';
  collection: string;
  destination: string;
  evidence: readonly string[];
  // Shared destination/consent entries may cover several events (archive#2486).
  usageTelemetry?: readonly { event: string; properties: readonly string[] }[];
};

/**
 * Declared store classifications and operational descriptions. Generated-byte
 * checks do not establish completeness or approve these classifications.
 */
const PRIVACY_INVENTORY: readonly PrivacyInventoryEntry[] = [
  {
    id: 'product-usage-telemetry',
    storeDataType: 'Other Usage Data',
    play: {
      dataType: 'App interactions, Other actions',
      collection: 'Optional',
    },
    linkedToIdentity: false,
    usedForTracking: false,
    purpose: 'Analytics',
    collection:
      'Versioned event IDs and producer timestamps rounded down to the UTC minute, inventory revision and monthly-rotating pseudonymous installation hash, allowlisted app version/platform/architecture and optional full Git hash with provenance source, release channel and build-stamp dirty flag on every event; Station startup metadata, classified session-recovery outcomes (failure category, recovery decision, and result), and engine-turn terminal outcomes (engine family and completed/aborted/failed result). Full delivery is independently admitted for each publisher only with a configured destination, resolved Full tier, empty/0 DO_NOT_TRACK and its current inventory disclosure receipt. The operator uses the saved address or STATION_PRODUCT_TELEMETRY_ENDPOINT (legacy alias STATION_TELEMETRY_ENDPOINT). Each receiver has its own Off/Lite/Full setting, and none is preselected. Built-in product telemetry waits for an explicit choice. Lite daily aggregates use the shared field catalog and carry a random event ID without an installation key. They include coarse daily token buckets per engine from conversations run in Station; outside CLI use is excluded, including read-only-attached and followed transcripts. The shared cacheInclusivePromptTokens rule adds cache reads and writes for declared disjoint providers; other providers retain reported input, with Codex cache inclusivity still unverified. Output is added once; reasoning is not added separately. Cumulative resets or corrections can undercount daily tokens because earlier dated figures become unallocated. Every repeated cumulative-engine session start, including a fresh start after a lost native session, establishes a new baseline. An initially recorded native resume withholds the whole first reported figure of each token component too; only later increases count. This baselining excludes inherited outside usage and can undercount the whole first turn when the engine reports once per turn, or part of it when it reports more often. Conversations taken over from an outside Codex CLI session currently contribute no tokens, because their usage updates are withheld entirely. Empty or unavailable throughput is omitted; an accounting-read failure does not suppress the remaining ping. Missing usage is not a measured zero. They send only for the completed previous UTC day with observed activity, at most once per UTC day per publisher after confirmation, and only for days after the one on which sharing was turned on. Headless starts explain how to confirm. The independent author sink requires a nonempty build-time address; operator configuration never disables or replaces it. Server-owned plugin lifecycle, settings-category and authenticated reported-surface connection events join the existing Full observations. Lite channel, distribution and layout-customization facts use explicit unknown values; Full sends only a stable, preview, nightly, dev or source-checkout channel and omits any other value, including the retired beta channel. Missing producers and unverified catalog values remain conservative custom/zero values; see the usage-telemetry reference. Explicit fixed-enum feedback is identifier-free and publisher-scoped. A tier-change reason sends once before applying a lower choice, including Off. Standalone reasons require a recorded lowering within 10 minutes. Inline and standalone reasons share a limit of one per publisher per UTC day. DO_NOT_TRACK suppresses both paths. A local payload ledger records sent attempts and coalesces dropped observations by publisher, reason and UTC day, bounded to 30 days and 5 MiB.',
    destination:
      'The operator-configured product destination from Settings or STATION_PRODUCT_TELEMETRY_ENDPOINT (legacy alias STATION_TELEMETRY_ENDPOINT). SHA-256 of a random per-install UUID concatenated with publisher ID and UTC YYYY-MM rotates monthly; it is pseudonymous, not anonymous, and is never linked to an account by Station. The independent author build constant is empty in source; its sender is inert when empty and cannot inherit operator credentials. The existing Full receipt authorizes only the operator; author Full uses a separate receipt bound to Kontour, the current inventory and the displayed build destination. Every receiver sees the network address a report arrives from. For Lite, the Kontour receiver in operation stores only a keyed hash of it (IPv4 address or IPv6 /48) with a random key for that UTC day, and erases both after the day closes; the Cloudflare storage history can hold them for up to 30 days. The receiver in this repository is never told the address; it replaces the one in operation once the owner deploys it.',
    evidence: [
      'src-server/services/usage-telemetry-inventory.ts',
      'src-server/services/usage-telemetry-service.ts',
      'src-server/services/telemetry-publisher-service.ts',
      'src-server/services/telemetry-local-state.ts',
      'deploy/telemetry-worker/src/receiver.ts',
    ],
    usageTelemetry: [
      { event: 'station_started', properties: ['version', 'platform', 'arch'] },
      {
        event: 'session_recovery',
        properties: ['failure_kind', 'decision', 'outcome'],
      },
      { event: 'engine_turn', properties: ['engine', 'outcome'] },
      { event: 'pane_opened', properties: ['pane'] },
      { event: 'plugin_installed', properties: ['plugin'] },
      { event: 'plugin_removed', properties: ['plugin'] },
      { event: 'setting_category_changed', properties: ['category'] },
      {
        event: 'client_connected',
        properties: ['surface', 'device_class', 'version'],
      },
      { event: 'setup_abandoned', properties: ['step'] },
      { event: 'engine_connect_failed', properties: ['engine'] },
      { event: 'safe_mode_entered', properties: ['reason'] },
      { event: 'plugin_disabled_after_crash', properties: ['plugin'] },
    ],
  },
  {
    id: 'opt-in-installation-analytics',
    storeDataType: 'Other Usage Data',
    play: {
      dataType: 'App interactions, Other actions',
      collection: 'Optional',
    },
    // A persistent code links this home's reports even without an account.
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'Analytics',
    collection:
      'Optional installation analytics replaces the daily Lite reports to Kontour while active. A separate explicit choice in the disabled-by-default preview links daily outcomes across days with a random pseudonymous code. Reports include a random event ID, UTC day, enrollment flag, group, OS, version, channel and bounded completed, failed and aborted turn counts. No provider credentials, accounts, prompts, paths or device names. Keep the local deletion secret private. Stop linked reports or delete them under Privacy & sharing → Usage numbers.',
    destination:
      'Kontour installation receiver only. Activity days are retained for 90 UTC days including today. Deletion removes live reports and blocks late retries. Cloudflare recovery history may persist up to 30 days. The receiver sees transport metadata.',
    evidence: [
      'src-server/services/installation-analytics.ts',
      'deploy/telemetry-worker/src/installation-store.ts',
      'packages/contracts/src/installation-analytics.ts',
    ],
  },
  {
    id: 'plugin-publisher-analytics',
    storeDataType: 'Other Usage Data',
    play: {
      dataType: 'App interactions, Other actions',
      collection: 'Optional',
    },
    linkedToIdentity: false,
    usedForTracking: false,
    purpose: 'Analytics',
    collection:
      'Signed public-registry plugins may declare bounded enum/count-bucket events. The kernel verifies current installation, applied signature identity and the operator public-catalog classification. Plugin publishers default Off and require explicit opt-in; a notice receipt alone never enables sending. Lite requires that publisher notice and sends one completed-previous-day plugin_daily v1 with bucketed marginal event/property histograms, schema/data/inventory revisions, publisher and random deduplication ID. Station adds no raw day, timestamp or installation key, but plugin-chosen counts within the declared inventory can encode a stable identifier; plugin Lite is not identifier-free. Full requires explicit per-publisher choice and current destination/inventory acknowledgement; batched plugin_event v1 records add declared event/bucketed properties, server timestamp and a publisher-specific monthly pseudonymous installation hash. DO_NOT_TRACK forces Off. Operator policies only lower defaults. Uninstall withdraws pending counts and receipts; an optional explicit fixed-enum reason sends before removal, capped once per publisher per UTC day and suppressed by Off and DNT. A per-Pane kernel capability attributes counts; plugin headers confer no authority and Agents cannot count. Each publisher admits at most 100 count requests and 100 Full observations per day; drops coalesce by publisher/day/reason. Delivery outcomes use the shared bounded 30-day/5-MiB local outbox. Distribution manifest loading and broker acceptance are deferred.',
    destination:
      'Only the signed plugin declaration HTTPS destination without credentials, query or fragment. Non-public literals and every non-public DNS answer are rejected; TLS is pinned to a validated address and redirects are refused. The SDK contacts the Station kernel, which sends without operator credentials. Direct receivers see network metadata including source IP. Full identities are derived from the existing random installation secret, publisher ID and UTC month; never account-derived. Kernel consent surfaces cannot be rebranded.',
    evidence: [
      'packages/contracts/src/plugin-telemetry.ts',
      'packages/shared/src/plugin-telemetry.ts',
      'src-server/services/plugin-telemetry-service.ts',
      'src-server/services/plugins/plugin-telemetry-admission.ts',
      'src-server/services/plugins/plugin-install-transaction.ts',
    ],
  },
  {
    id: 'otel-observability',
    storeDataType: 'Performance and Diagnostics',
    play: { dataType: 'Diagnostics', collection: 'Optional' },
    // The custom ID is a random installation hash (archive#2484), but it stays
    // the same, and names and operator attributes go along, so the whole payload
    // is not shown to be non-identifying: declared linked.
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'Analytics',
    collection:
      "OpenTelemetry metrics and traces carry Station's random installation hash, operating-system type, and instrument attributes. A trace record says which kind of request it was (method, route pattern, status), how long it took, the host and port of a request Station sent, Agent and tool names, token counts and the kind of an error; not the path as called, its query, the caller, the name Station was called by or the text of an error. Metric labels include Agent, tool, tool server, skill, plugin and model names, not a Project's name. The payload also names the service and the SDK, and carries the attributes the operator sets in OTEL_RESOURCE_ATTRIBUTES; Station does not enable the SDK's process and host resource detection. The custom installation hash does not establish that the complete payload is non-identifying. Station initializes export only when a saved collector address or OTEL_EXPORTER_OTLP_ENDPOINT is configured; saved collector changes activate after restart.",
    destination: 'The operator-configured OTLP endpoint.',
    evidence: ['src-server/telemetry.ts', 'src-server/telemetry/metrics.ts'],
  },
  {
    id: 'agent-messages',
    storeDataType: 'Other User Content',
    play: { dataType: 'Other in-app messages', collection: 'Required' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Messages a person writes to an agent go to their Station over their authenticated connection and are kept there with the chat.',
    destination:
      'The storage of the Station and the Provider or engine that chat uses, together with the context it needs.',
    evidence: [
      'src-server/routes/orchestration/orchestration.ts',
      'src-server/services/orchestration/event-store.ts',
    ],
  },
  {
    id: 'messages-between-people',
    storeDataType: 'Emails or Text Messages',
    play: { dataType: 'Other in-app messages', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Messages people write to each other in Task rooms and Project channels go to the Station over their authenticated connection and are kept there with their author. Other members of the Task or Project can read them, and an agent asked there receives them as context.',
    destination:
      'The storage of the Station, the other members, and the Provider or engine of an agent that is asked there.',
    evidence: [
      'src-server/services/projects/project-room-service.ts',
      'src-server/services/orchestration/project-task-room-runtime.ts',
    ],
  },
  {
    id: 'account-user-id',
    storeDataType: 'User ID',
    play: { dataType: 'User IDs', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Only when the operator enables accounts. The username and an opaque account ID identify the person on that Station. Sign-in sessions can also hold the IP address and user-agent of the request.',
    destination:
      'The authentication store of the Station and, when the operator configures one, the external sign-in provider.',
    evidence: [
      'src-server/services/identity/local-account-provider.ts',
      'src-server/services/identity/local-account-passkeys.ts',
    ],
  },
  {
    id: 'account-name',
    storeDataType: 'Name',
    play: { dataType: 'Name', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Only when the operator enables accounts. A Station set up for email accounts asks for a name; an external sign-in provider can supply one.',
    destination:
      'The authentication store of the Station and, when the operator configures one, the external sign-in provider.',
    evidence: [
      'src-server/services/identity/local-account-provider.ts',
      'src-server/services/identity/local-account-passkeys.ts',
    ],
  },
  {
    id: 'account-email',
    storeDataType: 'Email Address',
    play: { dataType: 'Email address', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Only when the operator enables accounts. A Station set up for email accounts asks for an email address; an external sign-in provider can supply one. A Station set up for usernames asks for none.',
    destination:
      'The authentication store of the Station and, when the operator configures one, the external sign-in provider.',
    evidence: [
      'src-server/services/identity/local-account-provider.ts',
      'src-server/services/identity/local-account-passkeys.ts',
    ],
  },
  {
    id: 'attached-files',
    storeDataType: 'Other User Content',
    play: { dataType: 'Files and docs', collection: 'Optional' },
    // Sent over the person's authenticated connection to their Station.
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Files a person attaches to a chat, Task or Project channel, or adds to a Project Library, go to their Station over their authenticated connection. Attachments stay as long as the chat, Task or channel message they belong to. A file that an agent delivers in a chat is kept with that chat in the same way. Library files stay until they are removed or the Project is deleted. Deleting a Project deletes its channels with their messages and files, and keeps its Tasks and chats with theirs. The operator can set STATION_ATTACHMENT_RETENTION_DAYS: chat files not used for that many days are then removed although the chat remains. It is unset by default and does not apply to Tasks or channels. STATION_ATTACHMENT_MAX_BYTES removes no file a chat or Task still uses; it refuses new ones.',
    destination:
      "The user's Station storage. A file sent to an agent also reaches the Provider or engine that chat uses.",
    evidence: [
      'src-server/services/orchestration/attachment-blob-store.ts',
      'src-server/services/orchestration/event-store.ts',
      'src-server/services/projects/task-room-attachments.ts',
      'src-server/services/projects/project-room-service.ts',
      'src-server/services/projects/project-room-deletion.ts',
      'src-server/services/projects/project-library-uploads.ts',
      'src-server/routes/projects/projects.ts',
    ],
  },
  {
    id: 'attached-photos-and-videos',
    storeDataType: 'Photos or Videos',
    play: { dataType: 'Photos, Videos', collection: 'Optional' },
    // Sent over the person's authenticated connection to their Station.
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Photos a person attaches to a chat, Task or Project channel, and photos or videos added to a Project Library, go to their Station over their authenticated connection. Attachments stay as long as the chat, Task or channel message they belong to. Library files stay until they are removed or the Project is deleted. Deleting a Project deletes its channels with their messages and files, and keeps its Tasks and chats with theirs. The operator can set STATION_ATTACHMENT_RETENTION_DAYS: chat files not used for that many days are then removed although the chat remains. It is unset by default and does not apply to Tasks or channels. STATION_ATTACHMENT_MAX_BYTES removes no file a chat or Task still uses; it refuses new ones.',
    destination:
      "The user's Station storage. A file sent to an agent also reaches the Provider or engine that chat uses.",
    evidence: [
      'src-server/services/orchestration/attachment-blob-store.ts',
      'src-server/services/orchestration/event-store.ts',
      'src-server/services/projects/task-room-attachments.ts',
      'src-server/services/projects/project-room-service.ts',
      'src-server/services/projects/project-room-deletion.ts',
      'src-server/services/projects/project-library-uploads.ts',
      'src-server/routes/projects/projects.ts',
    ],
  },
  {
    id: 'knowledge-content',
    storeDataType: 'Other User Content',
    play: { dataType: 'Files and docs', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Documents selected for Knowledge are stored through the configured Station storage. The selected embedding provider receives document chunks and search queries. The selected vector provider receives chunk text, vectors, and document metadata. Local defaults do not prevent a configured remote provider from receiving that content.',
    destination:
      'Station storage and the configured embedding and vector providers. Embedding choices include Bedrock, OpenAI-compatible, and Ollama endpoints; extension-provided vector storage follows its configured destination.',
    evidence: [
      'src-server/services/knowledge/knowledge-documents.ts',
      'src-server/services/knowledge/knowledge-service.ts',
      'src-server/providers/lancedb-provider.ts',
      'src-server/providers/llm/bedrock-embedding-provider.ts',
      'src-server/providers/llm/openai-compat-provider.ts',
      'src-server/providers/llm/ollama-provider.ts',
    ],
  },
  {
    id: 'private-memory',
    storeDataType: 'Other User Content',
    play: { dataType: 'Other user-generated content', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'When the default-off Private memory setting is on, an operator may stage memory content and evidence in an author-private root associated with the owner identity. Pending proposals are excluded from ordinary record lists and index rebuilds. The operator’s review decisions, any correction text they type and the time spent on each review are stored beside it. Rejecting a proposal keeps its text in Decided until the owner deletes it. Turning off Private memory stops collection and new chat briefs while retaining proposals and decisions. A configured embedding provider receives search queries and, when existing memory records are explicitly indexed, their chunks. While Private memory is on, a new Station-engine chat can send a short brief of confirmed memory to its model provider.',
    destination:
      'The user’s Station storage and, for searches or explicit indexing, the configured embedding provider. Pending proposals are not sent to that provider by index rebuild. The brief goes to the model provider the chat uses.',
    evidence: [
      'src-server/knowledge-store/memory-root.ts',
      'src-server/knowledge-store/memory-review.ts',
      'src-server/knowledge-store/memory-brief-provider.ts',
      'src-server/routes/knowledge/memory-routes.ts',
      'src-server/runtime/routes/runtime-routes.ts',
      'src-server/knowledge-index/sqlite-vec-index-provider.ts',
    ],
  },
  {
    id: 'voice-audio',
    storeDataType: 'Audio Data',
    play: { dataType: 'Voice or sound recordings', collection: 'Optional' },
    linkedToIdentity: false,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Microphone audio from an explicitly started voice session. The mobile client sends it over its authenticated Station voice WebSocket; Station forwards it to the configured speech-to-speech provider.',
    destination:
      "The user's Station and, for the built-in Nova Sonic provider, Amazon Bedrock. Any browser Web Speech provider handling is platform-defined and is NOT ESTABLISHED here.",
    evidence: [
      'src-ui/src/providers/voice/NovaVoiceSessionAdapter.ts',
      'src-server/voice/providers/nova-sonic.ts',
    ],
  },
  {
    id: 'agent-activity-push',
    storeDataType: 'Other User Content',
    play: { dataType: 'Other in-app messages', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      "An agent-activity card for a registered paired phone contains up to five sessions' titles, Project names, status, and activity counts. Titles can contain text from the user's request. The card is encrypted with the registration's payload key before delivery through Android FCM or iOS APNs Live Activities. The gateway and push provider can see routing tokens or channel IDs, registration identity, the Station push-key fingerprint, delivery timing and size, and transport control fields such as event and alert priority. They do not receive the card's session titles or Project names in plaintext. Delivery requires an active native-push registration; registration and notification settings determine which device receives it.",
    destination:
      'The configured push gateway (STATION_PUSH_GATEWAY_URL, default https://push.kontourai.io), then Google Firebase Cloud Messaging on Android or Apple Push Notification service on iOS. The gateway forwards sealed content and does not hold its decryption key.',
    evidence: [
      'src-server/services/notifications/agent-activity-publisher.ts',
      'src-server/services/notifications/agent-activity-card.ts',
      'src-server/services/notifications/agent-activity-seal.ts',
      'src-server/routes/operations/native-push-routes.ts',
      'deploy/push-gateway/src/gateway.ts',
      'deploy/push-gateway/src/apns-request.ts',
    ],
  },
  {
    id: 'station-notification-push',
    storeDataType: 'Other User Content',
    play: { dataType: 'Other in-app messages', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Notifications selected by Station delivery policy for registered paired phones. Bounded notification title/body and routing identities are encrypted with the registration payload key. Android and iOS alerts can also carry a sealed Session reference that a tap opens; Android also receives retractions. On iOS, an alert requires the separately registered APNs alert token; the gateway selects fixed public alert text from the supplied kind while carrying the notification text only inside the sealed payload. Content-hiding settings remove or replace title/body before encryption. The gateway and push provider still see routing metadata, urgency or alert kind, size and timing. A successful gateway send does not prove the phone displayed it.',
    destination:
      'The configured Kontour push gateway, then Google FCM for Android or Apple APNs for iOS. Without an iOS Notification Service Extension opening the sealed payload, iOS displays the fixed generic alert text.',
    evidence: [
      'src-server/services/notifications/delivery/fcm-alert-channel.ts',
      'src-server/services/notifications/delivery/apns-alert-channel.ts',
      'src-server/services/notifications/agent-activity-seal.ts',
      'src-server/routes/operations/native-push-routes.ts',
      'deploy/push-gateway/src/apns-request.ts',
    ],
  },
  {
    id: 'push-gateway-records',
    storeDataType: 'Device ID',
    play: { dataType: 'Device or other IDs', collection: 'Optional' },
    linkedToIdentity: true,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Only for a phone registered for push. The gateway uses the push token and registration ID to deliver a message and writes neither, nor the sealed content, to its records. For iOS Live Activities it keeps a hash of the push-to-start token with the number of starts that UTC day, for that day and the next, and for each delivery channel its Apple channel ID, app ID, environment, a hash of the Station push key and the creation time, for 12 hours. A cleanup runs every three minutes. It counts requests per network address, Station key and hashed token in one-minute windows. Its error log holds fixed sentences, known error codes, app IDs and counts, never a push token, registration ID or content; request logs are off. Cloudflare documents a maximum log retention of 7 days (read 24 December 2026). On Android the Firebase Cloud Messaging library also creates an installation ID, once push is turned on.',
    destination:
      'The Kontour push gateway on Cloudflare (or the one configured with STATION_PUSH_GATEWAY_URL), then Google Firebase Cloud Messaging or Apple Push Notification service, which have their own retention rules.',
    evidence: [
      'deploy/push-gateway/src/gateway.ts',
      'deploy/push-gateway/src/channel-ledger.ts',
      'deploy/push-gateway/src/log-safe.ts',
      'deploy/push-gateway/wrangler.jsonc',
      'src-desktop/plugins/agent-activity/android/src/main/java/io/kontourai/station/agentactivity/AgentActivityPlugin.kt',
    ],
  },
  {
    id: 'camera-qr-pairing',
    storeDataType: 'Other User Content',
    play: {
      dataType: 'None: processed on the device',
      collection: 'Not collected',
    },
    linkedToIdentity: false,
    usedForTracking: false,
    purpose: 'App Functionality',
    collection:
      'Camera frames are read only while the user opens the QR pairing scanner. The scanner decodes a pairing code in the WebView.',
    destination:
      "Local WebView processing; the decoded pairing value is used to pair with the user's Station. Camera imagery is not sent to a Station-operated third party by this scanner.",
    evidence: ['packages/connect/src/react/QRScanner.tsx'],
  },
] as const satisfies readonly PrivacyInventoryEntry[];

const DATA_SAFETY_PATH = 'docs/reference/play-data-safety.md';
const POLICY_PATH = 'docs/privacy-policy.md';
const IOS_PRIVACY_PATH = 'src-desktop/gen/apple/PrivacyInfo.xcprivacy';

function bool(value: boolean): string {
  return value ? 'true' : 'false';
}

const APPLE_DATA_TYPE: Record<StoreDataType, string> = {
  'Audio Data': 'NSPrivacyCollectedDataTypeAudioData',
  'Device ID': 'NSPrivacyCollectedDataTypeDeviceID',
  'Other User Content': 'NSPrivacyCollectedDataTypeOtherUserContent',
  'Other Usage Data': 'NSPrivacyCollectedDataTypeOtherUsageData',
  'Performance and Diagnostics':
    'NSPrivacyCollectedDataTypeOtherDiagnosticData',
  'Photos or Videos': 'NSPrivacyCollectedDataTypePhotosorVideos',
  'Emails or Text Messages': 'NSPrivacyCollectedDataTypeEmailsOrTextMessages',
  'User ID': 'NSPrivacyCollectedDataTypeUserID',
  Name: 'NSPrivacyCollectedDataTypeName',
  'Email Address': 'NSPrivacyCollectedDataTypeEmailAddress',
};
const APPLE_PURPOSE = {
  Analytics: 'NSPrivacyCollectedDataTypePurposeAnalytics',
  'App Functionality': 'NSPrivacyCollectedDataTypePurposeAppFunctionality',
} as const;

function inventoryRows(
  inventory: readonly PrivacyInventoryEntry[] = PRIVACY_INVENTORY,
): string {
  return inventory
    .map(
      (entry) =>
        `| \`${entry.id}\` | ${entry.storeDataType} | ${bool(entry.linkedToIdentity)} | ${bool(entry.usedForTracking)} | ${entry.purpose} | ${entry.collection} | ${entry.destination} | ${entry.evidence.map((path) => `\`${path}\``).join(', ')} |`,
    )
    .join('\n');
}

/**
 * Synthetic inventories exercise both flag values independently of today's
 * declarations; all-false production data once hid propagation bugs (archive#2484).
 */
export function renderPrivacyInfo(
  inventory: readonly PrivacyInventoryEntry[] = PRIVACY_INVENTORY,
): string {
  const appleDeclarations = new Map<string, PrivacyInventoryEntry>();
  for (const entry of inventory) {
    const key = `${entry.storeDataType}:${entry.purpose}`;
    const previous = appleDeclarations.get(key);
    appleDeclarations.set(key, {
      ...entry,
      linkedToIdentity:
        entry.linkedToIdentity || previous?.linkedToIdentity === true,
      usedForTracking:
        entry.usedForTracking || previous?.usedForTracking === true,
    });
  }
  const collected = [...appleDeclarations.values()]
    .map(
      (entry) =>
        `    <dict><key>NSPrivacyCollectedDataType</key><string>${APPLE_DATA_TYPE[entry.storeDataType]}</string><key>NSPrivacyCollectedDataTypeLinked</key><${entry.linkedToIdentity ? 'true' : 'false'}/><key>NSPrivacyCollectedDataTypeTracking</key><${entry.usedForTracking ? 'true' : 'false'}/><key>NSPrivacyCollectedDataTypePurposes</key><array><string>${APPLE_PURPOSE[entry.purpose]}</string></array></dict>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSPrivacyTracking</key>
  <${inventory.some((entry) => entry.usedForTracking) ? 'true' : 'false'}/>
  <key>NSPrivacyTrackingDomains</key>
  <array/>
  <key>NSPrivacyCollectedDataTypes</key>
  <array>
${collected}
  </array>
  <key>NSPrivacyAccessedAPITypes</key>
  <array>
    <dict><key>NSPrivacyAccessedAPIType</key><string>NSPrivacyAccessedAPICategoryFileTimestamp</string><key>NSPrivacyAccessedAPITypeReasons</key><array><string>C617.1</string></array></dict>
  </array>
</dict>
</plist>
`;
}

export function renderPlayDataSafety(
  inventory: readonly PrivacyInventoryEntry[] = PRIVACY_INVENTORY,
): string {
  const anyTracking = inventory.some((entry) => entry.usedForTracking);
  return `# Google Play Data Safety — Station\n\nGenerated from the declared inventory in \`src-server/services/privacy-inventory.ts\`, which also produces \`${IOS_PRIVACY_PATH}\`. These are draft answers derived from the declared inventory, not an approval or a complete data-flow assessment. Review the operational gaps in the [privacy policy](../privacy-policy.md#review-scope) before any submission. Do not edit this generated file by hand.\n\n## Declared answers\n\n- **Does the app collect or share any required user data types?** Yes. What a person sends to their Station leaves the phone, and so does the data listed below under its conditions.\n- **Does this inventory declare any data as used for tracking?** ${anyTracking ? 'Yes.' : 'No.'}\n- **Is all of it encrypted in transit?** No. The Android app allows a plain HTTP connection to a Station, see [Encryption in transit](../privacy-policy.md#review-scope).\n- **Is any of it processed ephemerally only?** No.\n- **Is any of it shared?** No. Google exempts service providers and transfers a person starts and reasonably expects; the push providers and the services a person chooses are declared on that basis.\n\nFor the username, name and email address, also choose the purpose Account management in the form: this table has room for one purpose per row.\n\nThe Play form has no question about linkage; the [privacy policy](../privacy-policy.md#data-inventory) lists it for Apple.\n\n| Inventory entry | Play data type | Required or optional | Destination | Declared purpose | Declared tracking |\n| --- | --- | --- | --- | --- | --- |\n${inventory.map((entry) => `| \`${entry.id}\` | ${entry.play.dataType} | ${entry.play.collection} | ${entry.destination} | ${entry.purpose} | ${entry.usedForTracking ? 'Yes' : 'No'} |`).join('\n')}\n\n## Conditions and evidence\n\n| Inventory entry | Collection and condition | Code evidence |\n| --- | --- | --- |\n${inventory.map((entry) => `| \`${entry.id}\` | ${entry.collection} | ${entry.evidence.map((path) => `\`${path}\``).join(', ')} |`).join('\n')}\n\n## Owner action\n\nReview completeness, the shipped features, configured providers, and store classifications before approving these answers. Reconcile any approved changes with the inventory, generated artifacts, and public policy. Console submission is a separate owner action; generation does not perform it.\n`;
}

/**
 * What each field of the daily report says: the lines Settings shows under
 * "Everything a report can hold". A test beside that list compares the policy
 * with it, so the two cannot drift apart.
 */
const DAILY_REPORT_LINES: Record<keyof typeof STATION_DAILY_FIELDS, string> = {
  event: 'The kind of report: a daily one',
  event_id:
    'A random number, new in every report. No code links one day to the next',
  version: 'Station’s version',
  channel: 'Its release channel, for example the nightly one',
  platform: 'The operating system',
  arch: 'The kind of processor',
  surfaces_today:
    'Where you used Station: desktop, browser, phone or command line',
  first_active_this_week:
    'Whether it was your first day with Station that week',
  first_active_this_month:
    'Whether it was your first day with Station that month',
  install_age_bucket: 'How long Station has been installed, as a range',
  paired_devices_bucket: 'How many devices are paired, as a range',
  engines_used_today: 'Which kinds of engine you used',
  distribution: 'Which public edition of Station it is, or “custom”',
  public_plugins_enabled: 'The ids of public apps that are on',
  private_plugins_bucket: 'How many apps are installed, as a range',
  branding_overridden:
    'Whether the name, logo, colors or welcome text were changed',
  home_replaced: 'Whether the start page was replaced',
  layouts_customized: 'Whether layouts were changed',
  setup_abandoned_step: 'The step at which setup was left, if it was',
  engine_tokens_today:
    'Tokens for each kind of engine, as a range. Only chats in Station count',
  engine_connect_failures:
    'Which kinds of engine could not connect, and how often, as a range',
  safe_mode_entered: 'How often Station was started in safe mode',
  plugin_disabled_after_crash: 'How often an app was turned off after a crash',
};

function usageReports(): string {
  const list = (lines: readonly string[]) =>
    lines.map((line) => `- ${line}`).join('\n');
  return `## What usage numbers hold

Nothing is sent until somebody chooses. The daily report goes to Kontour, which makes Station, at most once a day and only for days on which Station was used. It doesn't say who you are and holds no messages or files. This is everything it can hold:

${list(Object.values(DAILY_REPORT_LINES))}

Like every website, Kontour's receiver sees your network address when a report arrives. It keeps a coded form of it for that day; backups can hold it for up to 30 days.

Kontour's receiver keeps each daily report for up to 90 days, counting the day it arrives. After that it keeps only daily counts for each answer and the weekly estimates it publishes, with no end date. Its storage history can hold a deleted report for up to 30 more days.

Kontour publishes weekly estimates made from these reports at https://telemetry.kontourai.io/public/. Each number is changed by chance first, so that single reports don't show.

Detailed adds single events to the daily report. Kontour's official receiver doesn't take them; a receiver of your own can:

${list(Object.values(DETAILED_EVENT_WORDS))}

Each event comes with the minute it happened, Station's version and build, and the kind of computer Station runs on. One code links them; it changes every month.

To stop, choose Send nothing under Settings → Privacy & sharing → Usage numbers. The same page shows the newest reports sent in the last 30 days, word for word.`;
}

export function renderPrivacyPolicy(): string {
  return `# Station Privacy Policy\n\n*Generated working copy from Station's declared privacy inventory. Code and tests establish only the operational facts and checks described here. Store classifications, completeness, provider practices, and publication status require separate review.*\n\nStation can run on a user's own machine or an operator's server. Networked features send data according to their configuration, registration, and use. The built-in daily report carries no name, account or installation identifier; the receiver still sees the network address they arrive from. Plugin Lite is opt-in and contains plugin-chosen counts which can encode identifiers; Station adds no identifier. Full product-usage telemetry is pseudonymous: it uses a publisher-specific monthly-rotating hash of a random installation secret, never linked to an account by Station. It is not anonymous; this does not describe every field in OpenTelemetry exports. Desktop builds with an updater contact their configured release feed. Agent execution sends messages, supported attachments, tool results, and selected context to the chosen Provider or engine. A local executable may use hosted inference or external tools; its service configuration and privacy practices still apply.\n\nThe operator can opt in to account allowance reads from an undocumented Anthropic or OpenAI endpoint. Station sends that account’s saved sign-in token only to its named provider endpoint for this read. Each account starts with this choice off. See [Provider honesty](decisions/provider-honesty.md).\n\n${usageReports()}\n\n## Data inventory\n\nThe linkage, tracking, and purpose columns below are declarations in the source inventory. They are not conclusions derived by the generator. The rows do not yet cover every data flow listed in the review scope.\n\n| Inventory entry | Data type | Declared linkage | Declared tracking | Declared purpose | Collection and condition | Destination | Code evidence |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${inventoryRows()}\n\n## Review scope\n\nThe audit identified these additional flows and classification questions. They must be reconciled with the store declarations before those declarations can be treated as complete:\n\n- **OpenTelemetry resource attributes.** Station supplies a random installation hash and OS type, and names the service and the SDK. It reads further attributes only from the operator's OTEL_RESOURCE_ATTRIBUTES; it does not enable the SDK's process and host detection. Spans and metrics carry their own instrument attributes. Review the exported fields and destination; the custom identifier alone does not substantiate the inventory's linkage declaration. See [Monitoring](guides/monitoring.md).\n- **Optional local accounts and external sign-in.** When local accounts are enabled, Station stores account and session information for authentication and recovery. With the Member passkeys preview on, it also stores each passkey's public key, credential ID, signature counter, name and authenticator details (model identifier, whether it is synced); never a private key or biometric data. A configured OIDC provider is contacted for discovery at startup and exchanges login and identity data during sign-in. Returned account, token, and session records are retained in the operator's authentication store. Available request headers can supply session IP address and user-agent. Authentication is separate from Device and Project authorization. See [Deployment authentication](guides/deployment-authentication.md) and the local-account provider and runtime in the server's identity directory.\n- **Encryption in transit.** The Android release build allows plain HTTP, because people reach a Station in their own network by IP address and Android can limit plain HTTP only by domain name. iOS allows it for local networks. So the Play answer is No. A Yes would need Stations addressed by name with certificates, or encryption inside the app's own connection.\n- **Browser Web Push.** After permission and paired-device registration, Station retains the subscription endpoint and encryption keys with the device. Selected notifications are encrypted for that browser's push service; content hiding replaces title/body but retains routing and deep-link fields. The push infrastructure still receives destination and transport metadata, timing, and size. This is separate from native phone push and is disabled in the normal hosted-tenant wiring. See [Web Push](guides/web-push-notifications.md).\n\nThe audit inspected source and pinned dependencies, with synthetic tests for selected paths. It did not exercise real identity-provider login, resource export, browser/phone delivery, or store submission. A matching generated artifact proves consistency with this inventory, not a complete assessment of collection or a legal classification.\n\n## Your choices\n\n- Usage numbers have one choice for each receiver: Send nothing, Daily report or Detailed (Off, Lite and Full in the configuration). The official Kontour receiver takes no Detailed reports. Nothing is preselected and nothing is sent until somebody chooses. Whoever agreed to the daily report while it was called anonymous is asked once more, and nothing is sent for them until they answer. The daily report is sent only for days with activity, to a configured address. Headless operators can confirm with station telemetry confirm, station config set telemetryTier, or STATION_TELEMETRY_TIER. Full requires that publisher's current disclosure. Do Not Track and managed Off override a sharing choice. The author build address is empty in source, so source builds send nothing to Kontour. Identifier-free explicit feedback targets only its publisher. A lowering can send its optional reason before applying Off; standalone reasons require a recent recorded lowering and a daily limit. DNT suppresses feedback. Choose under Settings → Privacy & sharing → Usage numbers. The local 30-day/5-MiB payload ledger is there under Sent last, or in station telemetry outbox. Nothing here enables a real endpoint.\n- Installation analytics is a separate opt-in. The persistent code links activity from everyone using this Station home. The linked-data declaration reflects this continuity. Under Privacy & sharing → Usage numbers, inspect recent acknowledged days, stop linked reports or delete them. Send nothing stops automatic product reporting. Keep the Station home until deletion succeeds.\n- Station initializes OTel export only when a saved collector address or an environment OTLP endpoint is configured. Saved collector changes activate after restart. Review OTEL_RESOURCE_ATTRIBUTES and instrument attributes as well as Station's explicit fields.\n- Knowledge delivery follows the configured storage, embedding, and vector providers; review remote provider settings before adding content.\n- The QR pairing scanner reads camera frames while it is open. The selected voice adapter controls microphone capture and its transport; these statements do not certify every possible extension's use of a device.\n- Native push requires device registration and current delivery eligibility. Removing registration prevents future selection; it does not recall a message already sent or displayed.\n- While browser notification permission is granted, turning off Push notifications in Settings or choosing Unsubscribe asks the browser to unsubscribe and Station to remove the registration. Revoking browser permission first can leave the Station registration in place.\n\n## Contact and public URL\n\n- Public policy URL: https://kontourai.io/privacy/station/\n- Contact: hello@kontourai.io\n\nPublic text should preserve the approved facts while omitting contributor-oriented source paths. A fingerprint mismatch identifies differing versions; review both the inventory and the approved public text before changing either. Regeneration does not publish the page or update a store listing.\n`;
}

export const PRIVACY_RENDERED_ARTIFACTS = {
  [IOS_PRIVACY_PATH]: renderPrivacyInfo(),
  [DATA_SAFETY_PATH]: renderPlayDataSafety(),
  [POLICY_PATH]: renderPrivacyPolicy(),
} as const;

/** Makes generated declarations fail closed when an artifact is hand-edited. */
export function assertPrivacyRenderedArtifacts(
  read: (path: keyof typeof PRIVACY_RENDERED_ARTIFACTS) => string,
): void {
  for (const [path, expected] of Object.entries(PRIVACY_RENDERED_ARTIFACTS)) {
    if (read(path as keyof typeof PRIVACY_RENDERED_ARTIFACTS) !== expected)
      throw new Error(
        `Privacy inventory drift: rendered artifact "${path}" does not match the inventory.`,
      );
  }
}

/** Prevent a new telemetry event/property from bypassing the store inventory. */
export function assertPrivacyInventoryCoversUsageTelemetry(
  events: Record<
    string,
    { properties: Record<string, unknown> }
  > = USAGE_TELEMETRY_EVENTS,
): void {
  const declared = new Map(
    PRIVACY_INVENTORY.flatMap((entry) =>
      (entry.usageTelemetry ?? []).map(
        (declaration) => [declaration.event, declaration.properties] as const,
      ),
    ),
  );
  for (const [event, definition] of Object.entries(events)) {
    const properties = declared.get(event);
    if (!properties)
      throw new Error(
        `Privacy inventory drift: telemetry event "${event}" is not declared.`,
      );
    for (const property of Object.keys(definition.properties)) {
      if (!properties.includes(property))
        throw new Error(
          `Privacy inventory drift: telemetry property "${event}.${property}" is not declared.`,
        );
    }
    for (const property of properties) {
      if (!(property in definition.properties))
        throw new Error(
          `Privacy inventory drift: declared telemetry property "${event}.${property}" is absent from code.`,
        );
    }
  }
}
