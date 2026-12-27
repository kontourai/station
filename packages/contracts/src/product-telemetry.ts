import {
  PLUGIN_TELEMETRY_PUBLISHER_ITEM_PATTERN,
  type PluginDailyPing,
  type PluginTelemetryBatch,
  type PluginTelemetryEvent,
} from './plugin-telemetry.js';
export const PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL = 2;
export const PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_CAPABILITY =
  'productTelemetryAcknowledgement';

// Revision 2 corrects the disclosure's earlier overstatement of anonymity.
// Revision 3 calls the daily part of it a report, no longer "anonymous", and
// says of each event what is sent and what is not (DETAILED_EVENT_WORDS).
export const FULL_DISCLOSURE_WORDING_REVISION = 3;

/**
 * Only something added needs a new question: more that is sent, a new event, or
 * words that promise less. Sending less never does. The consent revisions below
 * change with every field and word, though, so a change that only removes
 * something has to accept the revision before it as well.
 *
 * The words the daily report was agreed to under. Raise it when they change in
 * a way that matters to the answer: Station then asks everybody who said yes
 * once more, and sends nothing for them until they answer. It is part of the
 * consent only, never of what is sent.
 *
 * Revision 2 no longer calls the report "anonymous".
 */
export const LITE_DISCLOSURE_WORDING_REVISION = 2;

export const TELEMETRY_TIERS = ['off', 'lite', 'full'] as const;
export type TelemetryTier = (typeof TELEMETRY_TIERS)[number];
export type TelemetryPublisherId =
  | 'kontour'
  | 'operator'
  | `publisher:${string}`;
export function isTelemetryPublisherId(
  value: unknown,
): value is TelemetryPublisherId {
  if (value === 'kontour' || value === 'operator') return true;
  if (typeof value !== 'string' || !value.startsWith('publisher:'))
    return false;
  const item = value.slice('publisher:'.length).replace(/^[a-f0-9]{24}\//, '');
  return PLUGIN_TELEMETRY_PUBLISHER_ITEM_PATTERN.test(item);
}

export type TelemetryTierChoices = Partial<
  Record<TelemetryPublisherId, TelemetryTier>
>;
/**
 * What the CALLING credential may do with the shared usage-sharing choice,
 * decided by the same gates the server applies to each write. Reported per
 * request on `GET /api/usage-telemetry/disclosure` so a client offers only
 * actions that can succeed: a paired device may lower or keep tiers but not
 * raise them, and a QR-paired device cannot acknowledge or record a notice.
 * Absent on older servers.
 */
export interface TelemetryChoiceCapabilities {
  /** `POST /api/usage-telemetry/disclosure/acknowledgements` (confirms Full). */
  acknowledge: boolean;
  /** `POST /api/usage-telemetry/lite-notices` (records the shown notice). */
  recordNotice: boolean;
  /** `PUT /config/app` with tiers that keep or lower every publisher. */
  lower: boolean;
  /** `PUT /config/app` with a tier that raises any publisher. */
  raise: boolean;
  /**
   * For a destination with no saved choice, the tier `PUT /config/app`
   * compares a write against to decide lower or raise: its default with Do
   * Not Track ignored. A saved choice is its own baseline. Not caller-specific.
   */
  defaults: Partial<Record<TelemetryPublisherId, TelemetryTier>>;
}

export interface TelemetryTierResolution {
  tier: TelemetryTier;
  /**
   * `managed`: the machine's managed policy sets `limits.telemetry: false`
   * (#4521), which outranks every other input, Do Not Track included.
   */
  reason:
    | 'DNT'
    | 'managed'
    | 'policy'
    | 'default'
    | 'user'
    | 'disclosure'
    | 'environment';
}

/**
 * Whether a resolution forbids every send, a tier-lowered reason included:
 * Do Not Track, or a managed policy that turns telemetry off.
 */
export function telemetrySendingForbidden(
  resolution: Pick<TelemetryTierResolution, 'reason'> | undefined,
): boolean {
  return resolution?.reason === 'DNT' || resolution?.reason === 'managed';
}

/** A publisher's effective resolution alongside its separately saved choice. */
export interface TelemetryPublisherStatus extends TelemetryTierResolution {
  installationManagement?: 'available' | 'active' | 'paused';
  userChoice?: TelemetryTier;
  confirmationTier?: TelemetryTier;
  /**
   * With reason `managed`: the sentence clients show, naming the managing
   * organization (#4521). Absent otherwise and on older servers.
   */
  managedDenial?: string;
  /** Absent on older servers; consumers must wait for explicit availability. */
  fullAvailable?: boolean;
  destination?: string;
  endpointConfigured?: boolean;
  liteInventoryRevision?: string;
  liteInventory?: Record<string, unknown>;
  fullInventoryRevision?: string;
  liteNoticeShown?: boolean;
}

/** Policies affect defaults only; an identifying stream is never a default. */
export function resolveTelemetryTier(input: {
  userChoice?: TelemetryTier;
  distributionDefault?: TelemetryTier;
  operatorPolicy?: TelemetryTier;
  doNotTrack?: string;
  hasFullDisclosure: boolean;
  /** #4521: the managed policy turned telemetry off; nothing outranks it. */
  managedOff?: boolean;
}): TelemetryTierResolution {
  if (input.managedOff) return { tier: 'off', reason: 'managed' };
  if (
    input.doNotTrack !== undefined &&
    input.doNotTrack !== '' &&
    input.doNotTrack !== '0'
  )
    return { tier: 'off', reason: 'DNT' };
  if (input.userChoice !== undefined) {
    if (input.userChoice === 'full' && !input.hasFullDisclosure)
      return { tier: 'lite', reason: 'disclosure' };
    return { tier: input.userChoice, reason: 'user' };
  }
  const rank = { off: 0, lite: 1, full: 2 } as const;
  let tier: TelemetryTier = 'lite';
  for (const policy of [input.distributionDefault, input.operatorPolicy]) {
    if (policy !== undefined && rank[policy] < rank[tier]) tier = policy;
  }
  return { tier, reason: tier === 'lite' ? 'default' : 'policy' };
}

export const TELEMETRY_SURFACES = [
  'desktop',
  'web',
  'ios',
  'android',
  'cli',
] as const;
export const TELEMETRY_ENGINES = [
  'station',
  'acp',
  'bedrock',
  'claude',
  'codex',
  'muse',
  'ollama',
  'other',
] as const;
export const TELEMETRY_CHANNELS = [
  'stable',
  'preview',
  'nightly',
  'dev',
  'source-checkout',
] as const;
export const TELEMETRY_SETUP_STEPS = [
  'none',
  'welcome',
  'connection',
  'engine',
  'project',
  'pairing',
  'finish',
] as const;
export const TELEMETRY_TOKEN_BUCKETS = [
  '1-10k',
  '10k-100k',
  '100k-1M',
  '1M-10M',
  '10M+',
] as const;
export const TELEMETRY_COUNT_BUCKETS = ['0', '1', '2-3', '4+'] as const;
export const TELEMETRY_SETTING_CATEGORIES = [
  'appearance',
  'connections',
  'agents',
  'projects',
  'notifications',
  'privacy',
  'advanced',
  'other',
] as const;
export const TELEMETRY_FEEDBACK_REASONS = [
  'privacy',
  'too-much-data',
  'performance',
  'not-useful',
  'unexpected',
  'other',
  'skip',
] as const;
export type TelemetryFeedbackReason =
  (typeof TELEMETRY_FEEDBACK_REASONS)[number];
export const TELEMETRY_FEEDBACK_ACTIONS = [
  'tier-lowered',
  'plugin-uninstalled',
] as const;
export interface TelemetryFeedback {
  publisher: TelemetryPublisherId;
  action: (typeof TELEMETRY_FEEDBACK_ACTIONS)[number];
  reason: TelemetryFeedbackReason;
}

/** Every Lite field, including bounds, participates in the shown-notice revision. */
export const STATION_DAILY_FIELDS = {
  event: { domain: ['station_daily'] },
  event_id: { domain: 'uuid-v4' },
  version: { domain: 'public-release-version-or-custom', maxLength: 64 },
  channel: { domain: [...TELEMETRY_CHANNELS, 'unknown'] },
  platform: {
    domain: [
      'aix',
      'android',
      'cygwin',
      'darwin',
      'freebsd',
      'haiku',
      'linux',
      'netbsd',
      'openbsd',
      'sunos',
      'win32',
    ],
  },
  arch: {
    domain: [
      'arm',
      'arm64',
      'ia32',
      'loong64',
      'mips',
      'mipsel',
      'ppc',
      'ppc64',
      'riscv64',
      's390',
      's390x',
      'x64',
    ],
  },
  surfaces_today: { domain: TELEMETRY_SURFACES, arrayMax: 5 },
  first_active_this_week: { domain: 'boolean' },
  first_active_this_month: { domain: 'boolean' },
  install_age_bucket: { domain: ['0d', '1-7d', '8-30d', '31-90d', '91d+'] },
  paired_devices_bucket: { domain: TELEMETRY_COUNT_BUCKETS },
  engines_used_today: { domain: TELEMETRY_ENGINES, arrayMax: 8 },
  distribution: {
    domain: 'public-registry-id-or-none-or-custom-or-unknown',
    maxLength: 128,
  },
  public_plugins_enabled: {
    domain: 'public-registry-id',
    arrayMax: 20,
    maxLength: 128,
  },
  private_plugins_bucket: { domain: TELEMETRY_COUNT_BUCKETS },
  branding_overridden: { domain: 'boolean' },
  home_replaced: { domain: 'boolean' },
  layouts_customized: { domain: 'boolean-or-unknown' },
  setup_abandoned_step: { domain: TELEMETRY_SETUP_STEPS },
  engine_tokens_today: {
    domain: 'engine-token-buckets',
    meaning:
      'Reported tokens from conversations run in Station; outside CLI use excluded. Declared disjoint cache components included; resumed cumulative jumps withheld; empty or unavailable omitted.',
    buckets: TELEMETRY_TOKEN_BUCKETS,
    arrayMax: 8,
    optional: true,
  },
  engine_connect_failures: { domain: 'engine-count-buckets', arrayMax: 8 },
  safe_mode_entered: { domain: 'count', max: 65535 },
  plugin_disabled_after_crash: { domain: 'count', max: 65535 },
} as const;

type DailyDomain<D> = D extends readonly string[]
  ? D[number]
  : D extends 'boolean-or-unknown'
    ? boolean | 'unknown'
    : D extends 'boolean'
      ? boolean
      : D extends 'count'
        ? number
        : D extends 'engine-count-buckets'
          ? {
              engine: (typeof TELEMETRY_ENGINES)[number];
              bucket: (typeof TELEMETRY_COUNT_BUCKETS)[number];
            }
          : D extends 'engine-token-buckets'
            ? {
                engine: (typeof TELEMETRY_ENGINES)[number];
                bucket: (typeof TELEMETRY_TOKEN_BUCKETS)[number];
              }
            : string;
type DailyField<F extends { domain: unknown }> = F extends { arrayMax: number }
  ? DailyDomain<F['domain']>[]
  : DailyDomain<F['domain']>;
export type StationDailyPing = {
  [K in keyof typeof STATION_DAILY_FIELDS as (typeof STATION_DAILY_FIELDS)[K] extends {
    optional: true;
  }
    ? never
    : K]: DailyField<(typeof STATION_DAILY_FIELDS)[K]>;
} & {
  [K in keyof typeof STATION_DAILY_FIELDS as (typeof STATION_DAILY_FIELDS)[K] extends {
    optional: true;
  }
    ? K
    : never]?: DailyField<(typeof STATION_DAILY_FIELDS)[K]>;
};
export interface TelemetryConfirmationReceipt {
  publisher: TelemetryPublisherId;
  tier: TelemetryTier;
  inventoryRevision: string;
  confirmedAt: string;
  via: 'onboarding' | 'settings' | 'cli' | 'env' | 'managed';
}

export interface TelemetryLiteNoticeReceipt {
  publisher: TelemetryPublisherId;
  inventoryRevision: string;
  shownAt: string;
}
export const TELEMETRY_OUTBOX_LIMITS = {
  retentionDays: 30,
  maxBytes: 5 * 1024 * 1024,
  eviction: 'oldest-first',
} as const;
export interface TelemetryOutboxEntry {
  publisher: TelemetryPublisherId;
  tier: 'lite' | 'full';
  recordedAt: string;
  outcome: 'sent' | 'dropped';
  reason:
    | 'acknowledged'
    | 'off'
    | 'DNT'
    | 'disclosure'
    | 'notice'
    | 'unconfigured'
    | 'overflow'
    | 'expired'
    | 'transport'
    /** #4994: the receiver refused the batch with a permanent 4xx. */
    | 'rejected'
    | 'invalid';
  payload:
    | StationDailyPing
    | PluginDailyPing
    | PluginTelemetryEvent
    | PluginTelemetryBatch
    | ProductTelemetryBatch
    | TelemetryFeedback
    | { event: 'telemetry_dropped'; count: number };
}

/** The single public inventory for Station product usage telemetry. */
export const USAGE_TELEMETRY_EVENTS = {
  station_started: {
    description: 'Station completed startup.',
    properties: {
      version: {
        domain:
          'SemVer version (MAJOR.MINOR.PATCH, with optional prerelease/build metadata)',
      },
      platform: {
        domain: [
          'aix',
          'android',
          'cygwin',
          'darwin',
          'freebsd',
          'haiku',
          'linux',
          'netbsd',
          'openbsd',
          'sunos',
          'win32',
        ] as const,
      },
      arch: {
        domain: [
          'arm',
          'arm64',
          'ia32',
          'loong64',
          'mips',
          'mipsel',
          'ppc',
          'ppc64',
          'riscv64',
          's390',
          's390x',
          'x64',
        ] as const,
      },
    },
  },
  session_recovery: {
    description: 'A session recovery reached an existing classified outcome.',
    properties: {
      failure_kind: {
        domain: [
          'authentication',
          'capacity',
          'rate-limit',
          'unknown',
        ] as const,
      },
      decision: {
        domain: [
          'unsupported',
          'reconnect',
          'manual',
          'retry-now',
          'wait-until-reset',
        ] as const,
      },
      outcome: {
        domain: [
          'armed',
          'resumed',
          'succeeded',
          'failed',
          'canceled',
          'manual',
          'unsupported',
          'compensation-required',
          'indeterminate',
        ] as const,
      },
    },
  },
  engine_turn: {
    description: 'An engine turn reached a terminal outcome.',
    properties: {
      engine: {
        domain: [
          'station',
          'acp',
          'bedrock',
          'claude',
          'codex',
          'muse',
          'ollama',
          'other',
        ] as const,
      },
      outcome: {
        // archive#3451 finding 5: 'failed' added alongside the existing pair
        // — a genuine turn-scoped failure (a non-deferred `runtime.error`
        // carrying a `turnId`) is a terminal outcome the description already
        // claims to cover and previously was not.
        domain: ['completed', 'aborted', 'failed'] as const,
      },
    },
  },
  pane_opened: {
    description: 'A public pane or a custom pane was opened.',
    properties: { pane: { domain: 'public-registry-id-or-custom' } },
  },
  plugin_installed: {
    description: 'A public or custom plugin was installed.',
    properties: { plugin: { domain: 'public-registry-id-or-custom' } },
  },
  plugin_removed: {
    description: 'A public or custom plugin was removed.',
    properties: { plugin: { domain: 'public-registry-id-or-custom' } },
  },
  setting_category_changed: {
    description: 'A setting category changed; no key or value is sent.',
    properties: { category: { domain: TELEMETRY_SETTING_CATEGORIES } },
  },
  client_connected: {
    description: 'A client connected without a device identifier.',
    properties: {
      surface: { domain: TELEMETRY_SURFACES },
      device_class: {
        domain: ['desktop', 'phone', 'tablet', 'server', 'other'] as const,
      },
      version: {
        domain: 'public-release-version-or-custom',
      },
    },
  },
  setup_abandoned: {
    description: 'Setup was abandoned at a classified step.',
    properties: { step: { domain: TELEMETRY_SETUP_STEPS } },
  },
  engine_connect_failed: {
    description: 'An engine connection failed without error text.',
    properties: { engine: { domain: TELEMETRY_ENGINES } },
  },
  safe_mode_entered: {
    description: 'Station entered safe mode.',
    properties: {
      reason: { domain: ['startup', 'plugin-crash', 'user', 'other'] as const },
    },
  },
  plugin_disabled_after_crash: {
    description: 'A public or custom plugin was disabled after a crash.',
    properties: { plugin: { domain: 'public-registry-id-or-custom' } },
  },
} as const;

export type ProductTelemetryEventName = keyof typeof USAGE_TELEMETRY_EVENTS;

/**
 * What a person reads before they choose Detailed: each event Station sends,
 * what is sent of it and what is not. Part of the consent, never of the wire:
 * the descriptions above belong to the revision receivers check, so they stay.
 *
 * Each speaks of its own event: the daily report beside it may hold more, such
 * as the ids of public apps. An event without words here is not sent, whatever
 * else records it. To start
 * sending one, or more of one, write the words first; that asks everybody who
 * chose Detailed once more.
 */
export const DETAILED_EVENT_WORDS = {
  station_started: 'Station started.',
  engine_turn:
    'An engine finished an answer, was stopped or failed. The event says which kind of engine and which of the three, not the model, the chat or what was written.',
  session_recovery:
    'An engine failed in a chat, for example at a usage limit, and Station dealt with it. The events say what kind of failure it was, what Station decided and how each step went, not which engine or chat, nor the error text.',
  client_connected:
    'The desktop app, a browser or the command line connected to Station. The event says which of the three, not which device or who.',
  setting_category_changed:
    'A setting of this Station was changed. The event says whether it was about usage numbers or something else, not which setting or its value.',
  plugin_installed:
    'An app was installed, new or once more. The event doesn’t say which one.',
  plugin_removed: 'An app was removed. The event doesn’t say which one.',
} as const satisfies Partial<Record<ProductTelemetryEventName, string>>;
export type UsageTelemetryEvent = ProductTelemetryEventName;
type UsageTelemetrySemVer =
  | `${number}.${number}.${number}`
  | `${number}.${number}.${number}-${string}`
  | `${number}.${number}.${number}+${string}`
  | `${number}.${number}.${number}-${string}+${string}`;
export type ProductTelemetryPropertyDefinition = {
  domain: readonly string[] | string;
};
type UsageTelemetryPropertyValue<D extends ProductTelemetryPropertyDefinition> =
  D['domain'] extends readonly string[]
    ? D['domain'][number]
    : D['domain'] extends
          | 'public-registry-id-or-custom'
          | 'public-release-version-or-custom'
      ? string
      : UsageTelemetrySemVer;
export type UsageTelemetryProperties<E extends UsageTelemetryEvent> = {
  [K in keyof (typeof USAGE_TELEMETRY_EVENTS)[E]['properties']]: (typeof USAGE_TELEMETRY_EVENTS)[E]['properties'][K] extends infer D extends
    ProductTelemetryPropertyDefinition
    ? UsageTelemetryPropertyValue<D>
    : never;
};

/** Product reliability observations are separate from canonical personal usage receipts. */

/** Envelope disclosure and accepted field names share this authority. */
export const PRODUCT_TELEMETRY_ENVELOPE = {
  batch: {
    schema_version: 'Protocol version 1.',
    inventory_revision:
      'SHA-256 of the disclosed envelope and event inventory.',
    distinct_id:
      'SHA-256 of a separate random installation UUID concatenated with the publisher ID and UTC YYYY-MM; rotates monthly and is not a person identity.',
    events: 'One through twenty inventory observations.',
  },
  observation: {
    event_id: 'Random UUID assigned once at observation; unchanged on retry.',
    event: 'One name from the classified event inventory.',
    occurred_at:
      'Canonical UTC producer wall-clock time when track was called, rounded down to the minute.',
    observed_at:
      'Canonical UTC producer wall-clock time at buffer admission, rounded down to the minute.',
    build:
      'Allowlisted immutable process build metadata; missing facts stay absent.',
    properties: 'Only the event-specific classified properties below.',
  },
  build: {
    version: 'SemVer application version, present on every event.',
    platform: 'Operating-system platform from the startup inventory.',
    arch: 'CPU architecture from the startup inventory.',
    sha: 'Optional full 40 or 64 hex Git hash, paired with sha_source.',
    sha_source:
      'Optional build-stamp or checkout; checkout does not identify served bundle bytes.',
    channel: 'Optional stable, preview, nightly, dev or source-checkout.',
    dirty: 'Optional boolean supplied by the immutable build stamp.',
  },
} as const;

export interface ProductTelemetryBuild {
  version: string;
  platform: string;
  arch: string;
  /** Present only with its declared provenance; checkout SHA is not a bundle stamp. */
  sha?: string;
  sha_source?: 'build-stamp' | 'checkout';
  channel?: 'stable' | 'preview' | 'nightly' | 'dev' | 'source-checkout';
  dirty?: boolean;
}

export interface ProductTelemetryObservation {
  event_id: string;
  event: ProductTelemetryEventName;
  /** Producer wall clock when track was called; not receiver arrival time. */
  occurred_at: string;
  /** Producer wall clock when the disclosed observation entered its buffer. */
  observed_at: string;
  build: ProductTelemetryBuild;
  properties: Record<string, string>;
}

export interface ProductTelemetryBatch {
  schema_version: 1;
  inventory_revision: string;
  distinct_id: string;
  events: ProductTelemetryObservation[];
}

/** Receiver acknowledgement returned only after the bounded storage transaction commits. */
export interface ProductTelemetryCommitReceipt {
  protocol: 'station-product-commit/v1';
  receiptId: string;
  sourceId: string;
  eventIds: string[];
  inserted: number;
  alreadyPresent: number;
  storedAt: string;
}

export interface ProductTelemetryProbeRequest {
  protocol: 'station-product-probe/v1';
  inventoryRevision: string;
}

/** A source-authorized storage query; no product observation or commit receipt is inserted. */
export interface ProductTelemetryProbeReceipt {
  protocol: 'station-product-probe/v1';
  sourceId: string;
  inventoryRevision: string;
  checkedAt: string;
  storage: 'postgres-schema-v1';
}

/** Received product observations only; this is neither personal usage nor delivery accounting. */
export interface ProductTelemetryTrends {
  scope: 'received-product-observations';
  window: { from: string; to: string };
  retentionDays: number;
  eventTime: 'producer-wall-clock';
  deliveryCoverage: 'unknown';
  rows: Array<{
    day: string;
    event: string;
    version: string;
    sha: string | null;
    shaSource: string | null;
    engine: string | null;
    outcome: string | null;
    count: number;
  }>;
}

/** Public product observations only; no personal source or installation identifiers. */
export interface ProductTelemetryIncidentGroup {
  id: string;
  event: 'engine_turn' | 'session_recovery';
  engine: string | null;
  failureKind: string;
  build: ProductTelemetryBuild;
  firstSeen: string;
  lastSeen: string;
  observed: number;
  observedInstalls: number;
  affectedInstalls: number;
  populations: {
    succeeded: number;
    failed: number;
    aborted: number;
    unresolved: number;
    unknown: number;
  };
}

export interface ProductTelemetryIncidents {
  protocol: 'station-product-incidents/v1';
  scope: 'received-product-observations';
  window: { from: string; to: string };
  retentionDays: number;
  eventTime: 'producer-wall-clock';
  deliveryCoverage: 'unknown';
  storageProbes: 'not-recorded';
  rows: ProductTelemetryIncidentGroup[];
}

export function isProductTelemetryTrendWindow(
  from: string,
  to: string,
): boolean {
  const start = Date.parse(from),
    end = Date.parse(to);
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    new Date(start).toISOString() === from &&
    new Date(end).toISOString() === to &&
    end > start &&
    end - start <= 365 * 86400000
  );
}

/** Reject remote content outside the bounded, content-free receiver query shape. */
export function isProductTelemetryTrends(
  value: unknown,
): value is ProductTelemetryTrends {
  const object = (v: unknown, keys: string[]): v is Record<string, unknown> =>
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === keys.length &&
    Object.keys(v).every((k) => keys.includes(k));
  const text = (v: unknown, max: number) =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= max &&
    Array.from(v).every(
      (character) =>
        character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
    );
  if (
    !object(value, [
      'scope',
      'window',
      'retentionDays',
      'eventTime',
      'deliveryCoverage',
      'rows',
    ]) ||
    value.scope !== 'received-product-observations' ||
    value.eventTime !== 'producer-wall-clock' ||
    value.deliveryCoverage !== 'unknown' ||
    !object(value.window, ['from', 'to']) ||
    typeof value.window.from !== 'string' ||
    typeof value.window.to !== 'string' ||
    !isProductTelemetryTrendWindow(value.window.from, value.window.to) ||
    typeof value.retentionDays !== 'number' ||
    !Number.isInteger(value.retentionDays) ||
    value.retentionDays < 1 ||
    value.retentionDays > 90 ||
    !Array.isArray(value.rows) ||
    value.rows.length > 1000
  )
    return false;
  const disclosed = (event: unknown, property: string, candidate: unknown) => {
    if (candidate === null) return true;
    if (typeof event !== 'string' || typeof candidate !== 'string')
      return false;
    const definition = Object.entries(USAGE_TELEMETRY_EVENTS).find(
      ([name]) => name === event,
    )?.[1];
    const domain =
      definition &&
      Object.entries(definition.properties).find(
        ([name]) => name === property,
      )?.[1].domain;
    return Array.isArray(domain) && domain.includes(candidate);
  };
  return value.rows.every(
    (row) =>
      object(row, [
        'day',
        'event',
        'version',
        'sha',
        'shaSource',
        'engine',
        'outcome',
        'count',
      ]) &&
      typeof row.day === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.day) &&
      Number.isFinite(Date.parse(row.day)) &&
      new Date(row.day).toISOString().slice(0, 10) === row.day &&
      typeof row.event === 'string' &&
      Object.keys(USAGE_TELEMETRY_EVENTS).includes(row.event) &&
      text(row.version, 128) &&
      (row.sha === null ||
        (typeof row.sha === 'string' &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(row.sha))) &&
      (row.sha === null) === (row.shaSource === null) &&
      (row.shaSource === null ||
        row.shaSource === 'build-stamp' ||
        row.shaSource === 'checkout') &&
      disclosed(row.event, 'engine', row.engine) &&
      disclosed(row.event, 'outcome', row.outcome) &&
      typeof row.count === 'number' &&
      Number.isSafeInteger(row.count) &&
      row.count > 0,
  );
}

function incidentObject(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    required.every((key) => {
      // biome-ignore lint/suspicious/noPrototypeBuiltins: SDK consumers target ES2020, which lacks Object.hasOwn.
      return Object.prototype.hasOwnProperty.call(value, key);
    }) &&
    Object.keys(value).every(
      (key) => required.includes(key) || optional.includes(key),
    )
  );
}
function incidentCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function incidentDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
function incidentBuild(value: unknown): value is ProductTelemetryBuild {
  if (
    !incidentObject(
      value,
      ['version', 'platform', 'arch'],
      ['sha', 'sha_source', 'channel', 'dirty'],
    )
  )
    return false;
  return (
    typeof value.version === 'string' &&
    value.version.length <= 64 &&
    /^(?:custom|[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.test(
      value.version,
    ) &&
    USAGE_TELEMETRY_EVENTS.station_started.properties.platform.domain.some(
      (item) => item === value.platform,
    ) &&
    USAGE_TELEMETRY_EVENTS.station_started.properties.arch.domain.some(
      (item) => item === value.arch,
    ) &&
    (value.sha === undefined ||
      (typeof value.sha === 'string' &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value.sha))) &&
    (value.sha === undefined) === (value.sha_source === undefined) &&
    (value.sha_source === undefined ||
      value.sha_source === 'build-stamp' ||
      value.sha_source === 'checkout') &&
    (value.channel === undefined ||
      ['stable', 'preview', 'nightly', 'dev', 'source-checkout'].some(
        (item) => item === value.channel,
      )) &&
    (value.dirty === undefined || typeof value.dirty === 'boolean')
  );
}

/** Reject extra fields and inconsistent denominators before displaying or exporting a report. */
export function isProductTelemetryIncidents(
  value: unknown,
): value is ProductTelemetryIncidents {
  if (
    !incidentObject(value, [
      'protocol',
      'scope',
      'window',
      'retentionDays',
      'eventTime',
      'deliveryCoverage',
      'storageProbes',
      'rows',
    ]) ||
    value.protocol !== 'station-product-incidents/v1' ||
    value.scope !== 'received-product-observations' ||
    value.eventTime !== 'producer-wall-clock' ||
    value.deliveryCoverage !== 'unknown' ||
    value.storageProbes !== 'not-recorded' ||
    !incidentObject(value.window, ['from', 'to']) ||
    typeof value.window.from !== 'string' ||
    typeof value.window.to !== 'string' ||
    !isProductTelemetryTrendWindow(value.window.from, value.window.to) ||
    !incidentCount(value.retentionDays) ||
    value.retentionDays < 1 ||
    value.retentionDays > 90 ||
    !Array.isArray(value.rows) ||
    value.rows.length > 1000
  )
    return false;
  const from = Date.parse(value.window.from),
    to = Date.parse(value.window.to),
    ids = new Set<string>();
  return value.rows.every((row) => {
    if (
      !incidentObject(row, [
        'id',
        'event',
        'engine',
        'failureKind',
        'build',
        'firstSeen',
        'lastSeen',
        'observed',
        'observedInstalls',
        'affectedInstalls',
        'populations',
      ]) ||
      typeof row.id !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.id) ||
      ids.has(row.id) ||
      !incidentBuild(row.build) ||
      !incidentDate(row.firstSeen) ||
      !incidentDate(row.lastSeen) ||
      Date.parse(row.firstSeen) < from ||
      Date.parse(row.lastSeen) >= to ||
      row.firstSeen > row.lastSeen ||
      !incidentCount(row.observed) ||
      row.observed === 0 ||
      !incidentCount(row.observedInstalls) ||
      !incidentCount(row.affectedInstalls) ||
      row.affectedInstalls === 0 ||
      row.affectedInstalls > row.observedInstalls ||
      row.observedInstalls > row.observed ||
      !incidentObject(row.populations, [
        'succeeded',
        'failed',
        'aborted',
        'unresolved',
        'unknown',
      ])
    )
      return false;
    const counts = row.populations;
    let total = 0;
    for (const count of Object.values(counts)) {
      if (!incidentCount(count)) return false;
      total += count;
    }
    if (
      !incidentCount(counts.succeeded) ||
      !Number.isSafeInteger(total) ||
      total !== row.observed ||
      total - counts.succeeded < row.affectedInstalls
    )
      return false;
    if (row.event === 'engine_turn') {
      if (
        row.failureKind !== 'unclassified' ||
        !(
          row.engine === null ||
          USAGE_TELEMETRY_EVENTS.engine_turn.properties.engine.domain.some(
            (item) => item === row.engine,
          )
        )
      )
        return false;
    } else if (row.event === 'session_recovery') {
      if (
        row.engine !== null ||
        !USAGE_TELEMETRY_EVENTS.session_recovery.properties.failure_kind.domain.some(
          (item) => item === row.failureKind,
        )
      )
        return false;
    } else return false;
    ids.add(row.id);
    return true;
  });
}

export interface ProductTelemetryIncidentDraft {
  title: string;
  body: string;
  evidence: {
    protocol: 'station-product-incidents/v1';
    groupId: string;
    window: { from: string; to: string };
  };
}

/** Local reviewable text only. This function neither publishes nor grants attachment access. */
export function createProductTelemetryIncidentDraft(
  report: unknown,
  groupId: string,
): ProductTelemetryIncidentDraft | null {
  if (!isProductTelemetryIncidents(report)) return null;
  const group = report.rows.find((row) => row.id === groupId);
  if (!group) return null;
  const p = group.populations,
    b = group.build;
  return {
    title: `Observed ${group.event} incident: ${group.engine ?? 'recovery'} · ${b.version}`,
    evidence: {
      protocol: report.protocol,
      groupId,
      window: { ...report.window },
    },
    body: [
      `Observed incident group: ${groupId}`,
      `Evidence protocol: ${report.protocol}`,
      `UTC window: ${report.window.from} to ${report.window.to} (end excluded).`,
      `First/last problem observation: ${group.firstSeen} / ${group.lastSeen}.`,
      `Component: ${group.event}; engine: ${group.engine ?? 'unattributed'}; classification: ${group.failureKind}.`,
      `Process build: ${b.version}; platform: ${b.platform}; architecture: ${b.arch}; channel: ${b.channel ?? 'unknown'}; dirty: ${b.dirty === undefined ? 'unknown' : String(b.dirty)}.`,
      `Source revision: ${b.sha ?? 'unavailable'}; provenance: ${b.sha_source ?? 'unavailable'}. A checkout revision does not identify served bundle bytes.`,
      `Received populations: ${p.failed} failed; ${p.aborted} aborted; ${p.unresolved} unresolved; ${p.unknown} unknown; ${p.succeeded} succeeded.`,
      `Observed denominator: ${group.observed} received source/event observations in this component, classification and build cohort.`,
      `Reported installation identifiers: ${group.affectedInstalls} affected / ${group.observedInstalls} observed. These are not person or hardware counts.`,
      `Coverage: retained received product observations; ${report.retentionDays}-day retention. Delivery coverage is unknown. Storage probes create no product observations. Event time uses producer wall clocks.`,
      'Uncertainty: missing delivery and clock skew can change coverage. Counts alone do not establish a release regression or failure rate across all activity.',
      'Attachments: none. Review this draft and add reproduction steps. Attach diagnostics only through a separately approved sanitized diagnostic workflow.',
    ].join('\n\n'),
  };
}

/** User-supplied issue reference; existence and external write authority are not inferred. */
export interface ProductTelemetryIncidentLink {
  id: string;
  groupId: string;
  issue: { provider: 'github'; url: string; workItemRef: string };
  window: { from: string; to: string };
  createdAt: string;
  expiresAt: string;
}
export interface ProductTelemetryIncidentLinkReceipt {
  id: string;
  state: 'active' | 'deleted';
}

export * from './installation-analytics.js';
