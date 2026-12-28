import type {
  TelemetryPublisherStatus,
  TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import type {
  ProductTelemetryDeliveryStatus,
  TelemetryDeliveryStatus,
} from '@kontourai/station-contracts/telemetry-delivery';
import { SHARING_LABELS } from '../../../components/UsageSharingChoices';
import { clockTime, formatDateTime } from '../../../utils/relativeTime';
import type { PrivacyMark } from './PrivacyRow';

/**
 * The Privacy page as a picture: a mark, who gets something, and one short
 * line. What exactly is sent stands one click further. Every line has to be
 * true to the letter; `privacy-sentences.test.ts` holds the lists of fields
 * they were written for.
 */
export interface PrivacyLine {
  mark: PrivacyMark;
  description?: string;
  value?: string;
}

export const KONTOUR_DAILY_SENTENCE = 'To Kontour, at most once a day';

/** The answer in force for a receiver; undefined while nobody has given one. */
export function sharingAnswer(
  status: TelemetryPublisherStatus | undefined,
  draft?: TelemetryTier,
): TelemetryTier | undefined {
  return draft ?? status?.userChoice ?? status?.confirmationTier;
}

/** Nothing is claimed before it was read. */
const unread = (failed: boolean): PrivacyLine => ({
  mark: 'unread',
  ...(failed && { description: 'Station couldn’t read this' }),
});

export function kontourLine(
  status: TelemetryPublisherStatus | undefined,
  failed = false,
): PrivacyLine {
  if (!status) return unread(failed);
  const nothing = (description?: string, value = 'Off'): PrivacyLine => ({
    mark: 'none',
    description,
    value,
  });
  if (status.reason === 'managed')
    return nothing(
      status.managedDenial ?? 'Your organization turned this off.',
    );
  if (status.reason === 'DNT') return nothing('Do Not Track is on');
  if (status.endpointConfigured === false)
    return nothing('This build can’t send any to Kontour');
  if (status.installationManagement === 'active')
    return {
      mark: 'out',
      description: 'To Kontour, linked by a code',
      value: 'Linked reports',
    };
  const answer = sharingAnswer(status);
  if (answer === undefined)
    return nothing('Nothing is sent until you choose', 'Choose');
  if (answer === 'off' || status.tier === 'off') return nothing();
  return status.tier === 'full'
    ? {
        mark: 'out',
        description: 'To Kontour, with single events',
        value: SHARING_LABELS.full,
      }
    : {
        mark: 'out',
        description: KONTOUR_DAILY_SENTENCE,
        value: SHARING_LABELS.lite,
      };
}

export function linksLine(
  shares: readonly { state: string }[] | undefined,
  failed = false,
): PrivacyLine {
  // The page behind this row shows no list either while it can't be read.
  if (!shares || failed) return unread(failed);
  const live = shares.filter((share) => share.state === 'active');
  if (live.length === 0) return { mark: 'none', value: 'None' };
  return {
    mark: 'out',
    description: 'Anyone with a link can read that answer',
    value: String(live.length),
  };
}

/** A past moment: the time today, the date and time before that. */
function pastTime(at: number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? clockTime(at, now)
    : formatDateTime(new Date(at).toISOString(), 'an unknown time');
}

function host(address: string | undefined): string | undefined {
  return address && URL.canParse(address) ? new URL(address).host : undefined;
}

/** When what was sent there stopped being taken, if it did. */
export function failingSince(
  ...sent: ({ failingSince?: string | null } | undefined)[]
): number | undefined {
  const times = sent.flatMap((part) =>
    part?.failingSince ? [Date.parse(part.failingSince)] : [],
  );
  return times.length ? Math.min(...times) : undefined;
}

/** What a collector gets: the first part of Your own monitoring. */
export function collectorLine(
  delivery: TelemetryDeliveryStatus | undefined,
  address: string | undefined,
  now: number,
  failed = false,
): PrivacyLine {
  if (!delivery) return unread(failed);
  const { otel } = delivery;
  const name = host(address) ?? otel.host ?? 'your collector';
  if (otel.managedDenial)
    return { mark: 'none', description: otel.managedDenial, value: 'Off' };
  if (otel.phase === 'restart-required')
    return address
      ? {
          mark: 'trouble',
          description: 'Sends after Station restarts',
          value: 'On',
        }
      : { mark: 'none', value: 'Off' };
  if (!otel.endpointConfigured)
    return {
      mark: 'none',
      value: 'Off',
    };
  if (
    otel.phase === 'failed' ||
    otel.phase === 'stopped' ||
    otel.identity === 'failed'
  )
    return {
      mark: 'trouble',
      description: 'Sending could not start. The log says why',
      value: 'On',
    };
  const since = failingSince(otel.metrics, otel.traces);
  if (since !== undefined)
    return {
      mark: 'trouble',
      description: `${otel.metrics.failingSince && otel.traces.failingSince ? 'Nothing' : 'Not everything'} taken since ${pastTime(since, now)}`,
      value: 'On',
    };
  return {
    mark: 'out',
    description: `To ${name}`,
    value: 'On',
  };
}

/**
 * Why a receiver of one's own gets nothing although somebody may have chosen
 * it. With a collector that does get something, only that much is said.
 */
export function heldBack(
  status: TelemetryPublisherStatus | undefined,
  collectorSends = false,
): string | undefined {
  const so = collectorSends
    ? 'your own receiver gets no usage numbers'
    : 'nothing is sent';
  if (status?.reason === 'managed')
    return status.managedDenial ?? 'Your organization turned this off.';
  if (status?.reason === 'DNT') return `Do Not Track is on, so ${so}`;
  const answer = sharingAnswer(status);
  return status?.endpointConfigured === false && answer && answer !== 'off'
    ? `There’s no address, so ${so}`
    : undefined;
}

/** What a receiver of one's own gets of the usage numbers: the second part. */
export function ownReceiverLine(
  status: TelemetryPublisherStatus | undefined,
  product: ProductTelemetryDeliveryStatus | undefined,
  receiver: string | undefined,
  now: number,
  failed = false,
): PrivacyLine {
  if (!status) return unread(failed);
  const nothing = (description?: string, value = 'Off'): PrivacyLine => ({
    mark: 'none',
    description,
    value,
  });
  const reason = heldBack(status);
  if (reason || status.endpointConfigured === false) return nothing(reason);
  const answer = sharingAnswer(status);
  if (answer === undefined)
    return nothing('Nothing is sent until you choose', 'Choose');
  if (answer === 'off' || status.tier === 'off') return nothing();
  const value = SHARING_LABELS[status.tier];
  // Only what Detailed adds is acknowledged; the record names daily reports.
  const since = status.tier === 'full' ? failingSince(product) : undefined;
  if (since !== undefined)
    return {
      mark: 'trouble',
      description: `Not everything taken since ${pastTime(since, now)}`,
      value,
    };
  return {
    mark: 'out',
    description: `${status.tier === 'full' ? 'Daily report and single events' : 'Daily report'} to ${receiver ?? 'your own receiver'}`,
    value,
  };
}

/**
 * The one row for both. What is on in either part is on here, and nothing is
 * called off before both were read.
 */
export function monitoringLine(
  collector: PrivacyLine,
  ownReceiver: PrivacyLine,
): PrivacyLine {
  const parts = [collector, ownReceiver];
  const trouble = parts.find((part) => part.mark === 'trouble');
  if (trouble)
    return {
      mark: 'trouble',
      // One part's trouble says nothing about the other one.
      description: parts.some(
        (part) => part !== trouble && part.mark !== 'none',
      )
        ? 'Not everything arrives'
        : trouble.description,
      value: 'On',
    };
  const [first, second] = parts.filter((part) => part.mark === 'out');
  if (first)
    return {
      mark: 'out',
      description: second
        ? `${first.description}, ${second.description?.replace(/^./, (letter) => letter.toLowerCase())}`
        : first.description,
      value: 'On',
    };
  return (
    parts.find((part) => part.mark === 'unread' && part.description) ??
    parts.find((part) => part.mark === 'unread') ??
    parts.find((part) => part.value === 'Choose') ??
    parts.find((part) => part.description) ??
    collector
  );
}
