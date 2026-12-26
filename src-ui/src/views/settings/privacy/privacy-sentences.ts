import type {
  TelemetryPublisherStatus,
  TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import type { TelemetryDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { SHARING_LABELS } from '../../../components/UsageSharingChoices';
import {
  clockTime,
  formatDateTime,
  wakeTime,
} from '../../../utils/relativeTime';
import type { PrivacyMark } from './PrivacyRow';

/**
 * The sentences of the Privacy page. Each says who gets something and what,
 * and has to be true to the letter: `privacy-sentences.test.ts` holds the lists
 * of fields they were written for.
 */
export interface PrivacyLine {
  mark: PrivacyMark;
  description: string;
  value?: string;
}

export const KONTOUR_DAILY_SENTENCE =
  'Kontour, who makes Station, gets one small report for each day you use it. It doesn’t say who you are and holds no messages or files.';

/** The answer in force for a receiver; undefined while nobody has given one. */
export function sharingAnswer(
  status: TelemetryPublisherStatus | undefined,
  draft?: TelemetryTier,
): TelemetryTier | undefined {
  return draft ?? status?.userChoice ?? status?.confirmationTier;
}

export function kontourLine(
  status: TelemetryPublisherStatus | undefined,
): PrivacyLine {
  if (!status) return { mark: 'none', description: 'Reading what is set.' };
  const nothing = (description: string, value = 'Off'): PrivacyLine => ({
    mark: 'none',
    description,
    value,
  });
  if (status.reason === 'managed')
    return nothing(
      status.managedDenial ?? 'Your organization turned this off.',
    );
  if (status.reason === 'DNT')
    return nothing('Do Not Track is on, so nothing is sent.');
  if (status.endpointConfigured === false)
    return nothing('This build has no address at Kontour. Nothing is sent.');
  if (status.installationManagement === 'active')
    return {
      mark: 'out',
      description:
        'Kontour, who makes Station, gets one report for each day, and a code links them. They hold no messages or files.',
      value: 'Linked reports',
    };
  const answer = sharingAnswer(status);
  if (answer === undefined)
    return nothing('Nothing is sent until you choose.', 'Choose');
  if (answer === 'off' || status.tier === 'off')
    return nothing('Kontour, who makes Station, gets nothing.');
  return status.tier === 'full'
    ? {
        mark: 'out',
        description:
          'Kontour, who makes Station, gets the daily report and single events with their time. They don’t say who you are and hold no messages or files.',
        value: SHARING_LABELS.full,
      }
    : {
        mark: 'out',
        description: KONTOUR_DAILY_SENTENCE,
        value: SHARING_LABELS.lite,
      };
}

export function linksLine(
  shares: readonly { state: string; expiresAt: string }[] | undefined,
  now: number,
): PrivacyLine {
  if (!shares)
    return {
      mark: 'none',
      description: 'Links let somebody read one answer without signing in.',
    };
  const live = shares.filter((share) => share.state === 'active');
  if (live.length === 0)
    return {
      mark: 'none',
      description: 'You have not shared an answer.',
      value: 'None',
    };
  const last = Math.max(...live.map((share) => Date.parse(share.expiresAt)));
  const until = Number.isFinite(last) ? `, until ${wakeTime(last, now)}` : '';
  return {
    mark: 'out',
    description:
      live.length === 1
        ? `Anyone with the link can read that answer${until}.`
        : `Anyone with a link can read that answer${until && `${until} at the latest`}.`,
    value: live.length === 1 ? '1 link' : `${live.length} links`,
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

export function monitoringLine(
  delivery: TelemetryDeliveryStatus | undefined,
  address: string | undefined,
  now: number,
): PrivacyLine {
  const name = host(address) ?? 'Your collector';
  const otel = delivery?.otel;
  if (otel?.managedDenial)
    return { mark: 'none', description: otel.managedDenial, value: 'Off' };
  if (otel?.phase === 'restart-required')
    return {
      mark: 'trouble',
      description: address
        ? `Restart Station to send to ${name}. Until then nothing is sent.`
        : 'Restart Station to finish turning this off. Nothing is sent.',
      value: address ? 'On' : 'Off',
    };
  if (!otel?.endpointConfigured)
    return {
      mark: 'none',
      description:
        'Send request times and results to a collector you run yourself.',
      value: 'Off',
    };
  if (
    otel.phase === 'failed' ||
    otel.phase === 'stopped' ||
    otel.identity === 'failed'
  )
    return {
      mark: 'trouble',
      description: 'Sending could not start. Station’s log says why.',
      value: 'On',
    };
  const since = failingSince(otel.metrics, otel.traces);
  if (since !== undefined)
    return {
      mark: 'trouble',
      description:
        otel.metrics.failingSince && otel.traces.failingSince
          ? `${name} hasn’t taken anything since ${pastTime(since, now)}. Station keeps trying.`
          : `${name} hasn’t taken everything since ${pastTime(since, now)}. Station keeps trying.`,
      value: 'On',
    };
  return {
    mark: 'out',
    description: `${name} gets request times and results, and names such as agents, tools and servers.`,
    value: 'On',
  };
}
