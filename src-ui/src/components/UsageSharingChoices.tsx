import type {
  TelemetryChoiceCapabilities,
  TelemetryPublisherId,
  TelemetryPublisherStatus,
  TelemetryTier,
  TelemetryTierChoices,
} from '@kontourai/station-contracts/product-telemetry';
import { type Ref, useId } from 'react';
import { useUiMessages } from '../i18n/UiMessages';
import { Button } from './Button';
import '@kontourai/station-sdk/choice-tile.css';
import { PageCallout } from './PageCallout';
import './UsageTelemetryDisclosure.css';

export const SHARING_LABELS: Record<TelemetryTier, string> = {
  off: "Don't share",
  lite: 'Anonymous usage counts',
  full: 'Detailed usage to help improve Station',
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
 * failed; only Don't share is offered, because withdrawing must stay possible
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

/** How a Detailed explanation may end for this caller. */
export function detailedConfirmation(
  authority: TelemetryChoiceAuthority,
): 'save' | 'host' | 'none' {
  if (authority === undefined) return 'save';
  if (authority === 'loading' || authority === 'error') return 'none';
  return authority.acknowledge ? 'save' : 'host';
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
        Couldn't load the sharing options. You can try turning sharing off, or
        try again.{' '}
        {onRetry && (
          <Button variant="secondary" onClick={onRetry}>
            Retry loading
          </Button>
        )}
      </p>
    );
  if (authority.raise && authority.acknowledge) return null;
  return (
    <p data-testid="usage-sharing-limit">
      {authority.lower
        ? 'This device can keep or reduce sharing. More sharing is chosen on the host computer.'
        : 'Usage sharing is chosen on the host computer.'}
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
    .replace(/\bLite\b/g, 'Anonymous usage counts')
    .replaceAll('_', ' ');
}

/** One readable view of the server-owned definitions, for both sharing choices. */
export function UsageSharingIncluded(
  props: (
    | {
        data: SharingDisclosure;
        saveLabel?: string;
        dnt?: boolean;
        /** `host`: this caller cannot confirm Detailed; `none`: not known yet. */
        confirmation?: 'save' | 'host' | 'none';
      }
    | { counts: SharingCounts }
  ) & {
    heading?: string;
    /** Without its own heading, where the control that opened it names it. */
    bare?: boolean;
  },
) {
  const text = useUiMessages();
  const daily = 'counts' in props;
  const heading = props.heading ?? text("What's included");
  return (
    <section
      aria-label={heading}
      className="usage-telemetry-disclosure__included-content"
    >
      {!props.bare && <h3>{heading}</h3>}
      {!daily && props.data.authorDisclosure && (
        <p>
          Shared with Kontour at:{' '}
          {new URL(props.data.authorDisclosure.destination).host}
        </p>
      )}
      {daily ? (
        <p>
          App and device categories, feature use, customization, setup and
          connection trouble, plus coarse tokens per engine from conversations
          run in Station (outside CLI use is excluded). No identity, account or
          content.
        </p>
      ) : (
        <>
          <ul>
            <li>
              App build and device information, feature use, and setup or
              connection outcomes.
            </li>
            <li>
              A random installation code changes monthly and is different for
              each destination.
            </li>
            <li>
              Never account identity, conversation content, file paths,
              repository names, hostnames or branches.
            </li>
          </ul>
          {props.dnt ? (
            props.confirmation !== 'none' && (
              <p>{`Select ${props.saveLabel ?? text('Save')} to keep this choice for when Do Not Track is off.`}</p>
            )
          ) : props.confirmation === 'host' ? (
            <p>Detailed sharing is confirmed on the host computer.</p>
          ) : (
            props.confirmation !== 'none' && (
              <p>{`Review what's included, then select ${props.saveLabel ?? text('Save')} to confirm detailed sharing.`}</p>
            )
          )}
        </>
      )}
      <details className="usage-telemetry-disclosure__technical">
        <summary>Technical details</summary>
        {daily ? (
          <ul>
            {Object.entries(props.counts).map(([field, detail]) => (
              <li key={field}>
                <strong>
                  {field === 'event_id'
                    ? 'retry code'
                    : field.replaceAll('_', ' ')}
                </strong>
                :{' '}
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
        ) : (
          <>
            <p>
              Each event includes a random retry code, times rounded to the
              minute, and app build information: version, platform, CPU type,
              release channel, source revision and whether the build has local
              changes.
            </p>
            {props.data.envelope && (
              <ul>
                {props.data.envelope.split('\n\n').map((block) => (
                  <li key={block}>{readableSharingFields(block)}</li>
                ))}
              </ul>
            )}
            <ul>
              {Object.entries(props.data.events).map(([event, definition]) => (
                <li key={event}>
                  {definition.description}
                  <ul>
                    {Object.entries(definition.properties).map(
                      ([property, detail]) => (
                        <li key={property}>
                          {property.replaceAll('_', ' ')}:{' '}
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
          </>
        )}
      </details>
    </section>
  );
}

export function UsageSharingChoices({
  value,
  onChange,
  disabled,
  dnt,
  host,
  data,
  detailedAvailable = true,
  kontourLiteOnly = false,
  counts,
  onDetailedIntent,
  firstRun = false,
  card = false,
  confirmPreselectedLite = false,
  initialChoiceRef,
  selectable,
  confirmation,
}: {
  /**
   * Home's card: the three choices side by side with the counts first, and
   * no introduction of their own (the card's lede says it). What Anonymous
   * sends is shown by the card's own "See exactly what is sent".
   */
  card?: boolean;
  /** See `UsageSharingIncluded`. */
  confirmation?: 'save' | 'host' | 'none';
  /** Tiers this caller may choose; see `canChooseTelemetryTier`. */
  selectable?: (tier: TelemetryTier) => boolean;
  initialChoiceRef?: Ref<HTMLInputElement>;
  value: TelemetryTier | undefined;
  onChange: (tier: TelemetryTier) => void;
  disabled?: boolean;
  dnt?: boolean;
  host?: string;
  data?: SharingDisclosure;
  counts?: SharingCounts;
  onDetailedIntent?: () => void;
  detailedAvailable?: boolean;
  kontourLiteOnly?: boolean;
  firstRun?: boolean;
  confirmPreselectedLite?: boolean;
}) {
  const text = useUiMessages();
  const name = useId();
  return (
    <>
      {!card && (
        <p>
          Choose what usage information to share with Kontour.
          {firstRun && ' You can change this in Privacy & sharing.'}
        </p>
      )}
      {!firstRun && <p>Changes wait until you select Save.</p>}
      {host && <p>Also shared with: {host}</p>}
      {dnt && !card && (
        <PageCallout
          calloutId="usage-sharing-dnt"
          ariaLabel="Do Not Track"
          tone="info"
        >
          Do Not Track is on, so nothing is shared. The choice below applies if
          you turn it off.
        </PageCallout>
      )}
      <fieldset
        className={`usage-telemetry-disclosure__choices${card ? ' usage-telemetry-disclosure__choices--cards' : ''}`}
        disabled={disabled}
      >
        <legend className={card ? 'sr-only' : undefined}>Usage sharing</legend>
        {(card
          ? (['lite', 'off', 'full'] as const)
          : (['off', 'lite', 'full'] as const)
        ).map((tier) => (
          <label key={tier} className="choice-tile">
            <input
              ref={tier === (value ?? 'off') ? initialChoiceRef : undefined}
              type="radio"
              name={name}
              aria-label={text(SHARING_LABELS[tier])}
              aria-describedby={`${name}-${tier}-description`}
              checked={value === tier}
              disabled={
                (tier === 'full' && (!detailedAvailable || kontourLiteOnly)) ||
                (selectable !== undefined && !selectable(tier))
              }
              onClick={() => {
                if (tier === 'full') onDetailedIntent?.();
                if (
                  tier === 'lite' &&
                  value === 'lite' &&
                  confirmPreselectedLite
                )
                  onChange('lite');
              }}
              onChange={() => onChange(tier)}
            />
            <span>
              {text(SHARING_LABELS[tier])}
              <small
                className="usage-telemetry-disclosure__choice-note"
                id={`${name}-${tier}-description`}
              >
                {tier === 'off'
                  ? 'No automatic usage sharing.'
                  : tier === 'lite'
                    ? 'Daily counts, plus coarse tokens per engine from conversations run in Station. No ID, account or content.'
                    : kontourLiteOnly
                      ? 'Available for an additional receiver in Advanced settings.'
                      : 'Feature use. Monthly code. No account or content.'}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      {value === 'lite' &&
        counts &&
        !card &&
        (firstRun ? (
          <UsageSharingIncluded counts={counts} />
        ) : (
          <details className="usage-telemetry-disclosure__included">
            <summary>What's included</summary>
            <UsageSharingIncluded counts={counts} />
          </details>
        ))}
      {value === 'full' && data?.events && (
        <UsageSharingIncluded
          data={data}
          saveLabel={
            card ? 'Save choice' : firstRun ? 'Share detailed usage' : 'Save'
          }
          dnt={dnt}
          confirmation={confirmation}
        />
      )}
    </>
  );
}
