import type {
  STATION_DAILY_FIELDS,
  TelemetryChoiceCapabilities,
  TelemetryPublisherId,
  TelemetryPublisherStatus,
  TelemetryTier,
  TelemetryTierChoices,
} from '@kontourai/station-contracts/product-telemetry';
import { useId } from 'react';
import { Button } from './Button';
import '@kontourai/station-sdk/choice-tile.css';
import './UsageSharing.css';

export const SHARING_LABELS: Record<TelemetryTier, string> = {
  off: 'Send nothing',
  lite: 'Daily report',
  full: 'Detailed',
};

const TIER_RANK = { off: 0, lite: 1, full: 2 } as const;

export function kontourReceivesOnlyLite(
  status: TelemetryPublisherStatus | undefined,
): boolean {
  return status?.endpointConfigured === true && status.fullAvailable === false;
}

/**
 * What the server has said this caller may do with the usage-sharing choice.
 * `'loading'`: not known yet, so nothing is offered. `'error'`: the read
 * failed; only Send nothing is offered, because withdrawing must stay possible
 * (the server still enforces whether this caller may write). `undefined`: an
 * older host that settled without capabilities, ungated as before.
 */
export type TelemetryChoiceAuthority =
  | TelemetryChoiceCapabilities
  | 'loading'
  | 'error'
  | undefined;

/**
 * The tier `PUT /config/app` compares a write for `publisher` against: the
 * saved choice, else the server-reported default with Do Not Track ignored.
 * Never the EFFECTIVE tier, which DNT forces to Off without changing the
 * choice. The last fallback is the config route's own, for an older host.
 */
export function telemetryChoiceBaseline(
  publisher: TelemetryPublisherId,
  saved: TelemetryTierChoices | undefined,
  capabilities: TelemetryChoiceCapabilities | undefined,
): TelemetryTier {
  return (
    saved?.[publisher] ??
    capabilities?.defaults?.[publisher] ??
    (publisher.startsWith('publisher:') ? 'off' : 'lite')
  );
}

/**
 * Whether this caller may choose `tier` for every one of `publishers`. It
 * mirrors the server's own refusals: no telemetry write without `lower`; a
 * raise above any publisher's baseline without `raise`; Detailed outside DNT
 * without `acknowledge`, because saving it posts the acknowledgement first.
 */
export function canChooseTelemetryTier(
  authority: TelemetryChoiceAuthority,
  tier: TelemetryTier,
  publishers: readonly TelemetryPublisherId[],
  saved: TelemetryTierChoices | undefined,
  dnt: boolean,
): boolean {
  if (authority === undefined) return true;
  if (authority === 'loading') return false;
  if (authority === 'error') return tier === 'off';
  if (!authority.lower) return false;
  if (tier === 'full' && !dnt && !authority.acknowledge) return false;
  return (
    authority.raise ||
    publishers.every(
      (publisher) =>
        TIER_RANK[tier] <=
        TIER_RANK[telemetryChoiceBaseline(publisher, saved, authority)],
    )
  );
}

/** One line saying why some choices are unavailable, or nothing. */
export function TelemetryChoiceLimit({
  authority,
  onRetry,
}: {
  authority: TelemetryChoiceAuthority;
  onRetry?: () => void;
}) {
  if (authority === undefined || authority === 'loading') return null;
  if (authority === 'error')
    return (
      <p data-testid="usage-sharing-limit">
        Couldn't load the choices. You can still choose to send nothing.{' '}
        {onRetry && (
          <Button variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        )}
      </p>
    );
  if (authority.raise && authority.acknowledge) return null;
  return (
    <p data-testid="usage-sharing-limit">
      {authority.lower
        ? 'This device can keep the choice or send less. Sending more is chosen on the computer Station runs on.'
        : 'This is chosen on the computer Station runs on.'}
    </p>
  );
}

export type SharingDisclosure = {
  capabilities?: TelemetryChoiceCapabilities;
  additionalHost?: string;
  authorDisclosure?: SharingDisclosure & {
    destination: string;
    inventoryRevision: string;
  };
  envelope?: string;
  events: Record<
    string,
    {
      description: string;
      properties: Record<string, { domain: string | readonly string[] }>;
    }
  >;
};

export type SharingCounts = Record<
  string,
  {
    domain: string | readonly string[];
    arrayMax?: number;
    maxLength?: number;
    max?: number;
  }
>;

function readableSharingFields(text: string): string {
  return text
    .replaceAll('schema_version', 'format version')
    .replaceAll('inventory_revision', 'definition version')
    .replaceAll('distinct_id', 'monthly installation code')
    .replaceAll('event_id', 'retry code')
    .replace(/\bfull (?=\d)/gi, 'complete ')
    .replace(/\bpublisher\b/gi, 'destination')
    .replace(/\boperator\b/gi, 'additional destination')
    .replace(/\binventory\b/gi, 'included fields')
    .replace(/\breceipt\b/gi, 'confirmation')
    .replace(/\bFull\b/g, 'Detailed usage')
    .replace(/\bLite\b/g, 'The daily report')
    .replaceAll('_', ' ');
}

/**
 * What each field of the daily report says, in plain words. The type holds one
 * entry for every field, so a new field does not compile until somebody has
 * written what it says; read the sentences below and in
 * `privacy-sentences.test.ts` when that happens.
 */
export const DAILY_REPORT_WORDS: Record<
  keyof typeof STATION_DAILY_FIELDS,
  string
> = {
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

/** Everything a daily report can hold, from the host's own list of fields. */
export function DailyReportContents({ counts }: { counts: SharingCounts }) {
  return (
    <section aria-label="What’s in a report" className="usage-sharing-contents">
      <ul>
        {Object.keys(counts).map((field) => (
          <li key={field}>
            {(DAILY_REPORT_WORDS as Record<string, string>)[field] ??
              field.replaceAll('_', ' ')}
          </li>
        ))}
      </ul>
      <details>
        <summary>Technical details</summary>
        <ul>
          {Object.entries(counts).map(([field, detail]) => (
            <li key={field}>
              <code>{field}</code>:{' '}
              {Array.isArray(detail.domain)
                ? detail.domain.join(', ')
                : detail.domain}
              {detail.arrayMax !== undefined &&
                `; at most ${detail.arrayMax} entries`}
              {detail.maxLength !== undefined &&
                `; at most ${detail.maxLength} characters`}
              {detail.max !== undefined && `; at most ${detail.max}`}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** Everything the detailed events can hold, from the host's own list. */
export function DetailedContents({ data }: { data: SharingDisclosure }) {
  return (
    <section aria-label="What detailed adds" className="usage-sharing-contents">
      <p>Detailed adds these events to the daily report:</p>
      <ul>
        {Object.entries(data.events).map(([event, definition]) => (
          <li key={event}>{definition.description}</li>
        ))}
      </ul>
      <p>
        Each comes with the minute it happened, Station’s version and build, and
        the kind of computer Station runs on. One code links them; it changes
        every month.
      </p>
      <details>
        <summary>Technical details</summary>
        {data.envelope && (
          <ul>
            {data.envelope.split('\n\n').map((block) => (
              <li key={block}>{readableSharingFields(block)}</li>
            ))}
          </ul>
        )}
        <ul>
          {Object.entries(data.events).map(([event, definition]) => (
            <li key={event}>
              <code>{event}</code>
              <ul>
                {Object.entries(definition.properties).map(
                  ([property, detail]) => (
                    <li key={property}>
                      <code>{property}</code>:{' '}
                      {Array.isArray(detail.domain)
                        ? detail.domain.join(', ')
                        : detail.domain}
                    </li>
                  ),
                )}
              </ul>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/**
 * What Kontour's receiver keeps of the network address. True for the receiver
 * that runs today. When the one that keeps nothing of it is deployed, the
 * second sentence goes, together with the same sentence in the privacy policy.
 */
export function KontourAddressNote() {
  return (
    <p className="usage-sharing-note">
      Like every website, Kontour’s receiver sees your network address when a
      report arrives. It keeps a coded form of it for that day; backups can hold
      it for up to 30 days.
    </p>
  );
}

const CHOICE_WORDS: Partial<Record<TelemetryTier, string>> = {
  lite: 'Version, kind of computer, engines used and roughly how much',
  full: 'Also single events, linked by a code that changes every month',
};

/** What is sent to one receiver. Nothing is marked while nobody has chosen. */
export function SharingChoice({
  label,
  value,
  onChange,
  disabled,
  selectable,
  detailedAvailable,
}: {
  /** Names the group for assistive technology. */
  label: string;
  value: TelemetryTier | undefined;
  onChange: (tier: TelemetryTier) => void;
  disabled?: boolean;
  /** Tiers this caller may choose; see `canChooseTelemetryTier`. */
  selectable?: (tier: TelemetryTier) => boolean;
  /** This receiver takes detailed events; a choice it can't take isn't shown. */
  detailedAvailable: boolean;
}) {
  const name = useId();
  const tiers = (['off', 'lite', 'full'] as const).filter(
    (tier) => tier !== 'full' || detailedAvailable || value === 'full',
  );
  return (
    <fieldset className="usage-sharing-choices" disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      {tiers.map((tier) => (
        <label key={tier} className="choice-tile">
          <input
            type="radio"
            name={name}
            aria-label={SHARING_LABELS[tier]}
            aria-describedby={
              CHOICE_WORDS[tier] ? `${name}-${tier}` : undefined
            }
            checked={value === tier}
            disabled={
              (tier === 'full' && !detailedAvailable) ||
              (selectable !== undefined && !selectable(tier))
            }
            onChange={() => onChange(tier)}
          />
          <span>
            {SHARING_LABELS[tier]}
            {CHOICE_WORDS[tier] && (
              <small
                id={`${name}-${tier}`}
                className="usage-sharing-choices__note"
              >
                {CHOICE_WORDS[tier]}
              </small>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
