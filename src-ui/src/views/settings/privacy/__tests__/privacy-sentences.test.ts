import {
  PRODUCT_TELEMETRY_ENVELOPE,
  STATION_DAILY_FIELDS,
  type TelemetryPublisherStatus,
  USAGE_TELEMETRY_EVENTS,
} from '@kontourai/station-contracts/product-telemetry';
import type { TelemetryDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { expect, test } from 'vitest';
import { DAILY_REPORT_WORDS } from '../../../../components/UsageSharingChoices';
import {
  KONTOUR_DAILY_SENTENCE,
  kontourLine,
  linksLine,
  monitoringLine,
} from '../privacy-sentences';

const NOW = new Date(2026, 11, 26, 10, 0).getTime();
const today = (hour: number, minute: number) =>
  new Date(2026, 11, 26, hour, minute).toISOString();

const READ_AGAIN =
  'What is sent has changed. Read the sentences in privacy-sentences.ts, UsageSharingChoices.tsx and the notice in packages/shared/src/product-telemetry.ts: are they still true to the letter? If the answer to "may this be sent?" could change, raise LITE_DISCLOSURE_WORDING_REVISION or FULL_DISCLOSURE_WORDING_REVISION.';

/** The daily report the sentences were written for. */
test('the daily report holds exactly what its sentences say', () => {
  expect(Object.keys(STATION_DAILY_FIELDS).sort(), READ_AGAIN).toEqual([
    'arch',
    'branding_overridden',
    'channel',
    'distribution',
    'engine_connect_failures',
    'engine_tokens_today',
    'engines_used_today',
    'event',
    'event_id',
    'first_active_this_month',
    'first_active_this_week',
    'home_replaced',
    'install_age_bucket',
    'layouts_customized',
    'paired_devices_bucket',
    'platform',
    'plugin_disabled_after_crash',
    'private_plugins_bucket',
    'public_plugins_enabled',
    'safe_mode_entered',
    'setup_abandoned_step',
    'surfaces_today',
    'version',
  ]);
  expect(Object.keys(DAILY_REPORT_WORDS).sort()).toEqual(
    Object.keys(STATION_DAILY_FIELDS).sort(),
  );
  // "It doesn't say who you are": nothing free in it, only fixed lists,
  // ranges, counts, public ids and one random number for each report.
  expect(
    [
      ...new Set(
        Object.values(STATION_DAILY_FIELDS).flatMap(({ domain }) =>
          typeof domain === 'string' ? [domain] : [],
        ),
      ),
    ].sort(),
    READ_AGAIN,
  ).toEqual([
    'boolean',
    'boolean-or-unknown',
    'count',
    'engine-count-buckets',
    'engine-token-buckets',
    'public-registry-id',
    'public-registry-id-or-none-or-custom-or-unknown',
    'public-release-version-or-custom',
    'uuid-v4',
  ]);
});

test('Detailed adds exactly the events its sentence was written for', () => {
  expect(
    Object.fromEntries(
      Object.entries(USAGE_TELEMETRY_EVENTS).map(([event, { properties }]) => [
        event,
        Object.keys(properties).sort(),
      ]),
    ),
    READ_AGAIN,
  ).toMatchSnapshot('events');
  expect(PRODUCT_TELEMETRY_ENVELOPE, READ_AGAIN).toMatchSnapshot('envelope');
});

const kontour = (
  state: Partial<TelemetryPublisherStatus>,
): TelemetryPublisherStatus => ({
  tier: 'lite',
  reason: 'default',
  endpointConfigured: true,
  fullAvailable: false,
  ...state,
});

test.each([
  [{}, 'none', 'Nothing is sent until you choose.', 'Choose'],
  [
    { userChoice: 'lite', confirmationTier: 'lite', reason: 'user' },
    'out',
    KONTOUR_DAILY_SENTENCE,
    'Daily report',
  ],
  [
    { confirmationTier: 'lite', reason: 'environment' },
    'out',
    KONTOUR_DAILY_SENTENCE,
    'Daily report',
  ],
  [
    { tier: 'off', userChoice: 'off', reason: 'user' },
    'none',
    'Kontour, who makes Station, gets nothing.',
    'Off',
  ],
  [
    { tier: 'off', userChoice: 'lite', reason: 'DNT' },
    'none',
    'Do Not Track is on, so nothing is sent.',
    'Off',
  ],
  [
    { userChoice: 'lite', endpointConfigured: false },
    'none',
    'This build has no address at Kontour. Nothing is sent.',
    'Off',
  ],
] as const)(
  'Kontour’s row says what is true (%j)',
  (state, mark, description, value) => {
    expect(
      kontourLine(kontour(state as Partial<TelemetryPublisherStatus>)),
    ).toEqual({ mark, description, value });
  },
);

test('links count only while they work, and say how long', () => {
  const share = (state: string, expiresAt: string) => ({ state, expiresAt });
  expect(linksLine([share('expired', today(8, 0))], NOW)).toMatchObject({
    mark: 'none',
    value: 'None',
  });
  expect(linksLine([share('active', today(18, 0))], NOW)).toMatchObject({
    mark: 'out',
    value: '1 link',
    description: expect.stringMatching(
      /^Anyone with the link can read that answer, until 6:00\sPM\.$/,
    ),
  });
});

function delivery(
  otel: Partial<TelemetryDeliveryStatus['otel']>,
): TelemetryDeliveryStatus {
  const sent = {
    lastResult: 'accepted' as const,
    attempts: 1,
    accepted: 1,
    failed: 0,
    lastAttemptAt: null,
    lastAcceptedAt: null,
    lastFailureAt: null,
    failingSince: null,
  };
  return {
    otel: {
      phase: 'initialized',
      endpointConfigured: true,
      identity: 'ready',
      metrics: sent,
      traces: sent,
      ...otel,
    },
  } as unknown as TelemetryDeliveryStatus;
}
const failing = { failingSince: today(8, 12) } as never;

test('the own collector’s row says since when it takes nothing, and never more than is known', () => {
  const address = 'https://otel.example.com';
  expect(monitoringLine(delivery({}), address, NOW)).toEqual({
    mark: 'out',
    value: 'On',
    description:
      'otel.example.com gets request times and results, and names such as agents, tools and servers.',
  });
  expect(
    monitoringLine(
      delivery({ metrics: failing, traces: failing }),
      address,
      NOW,
    ),
  ).toMatchObject({
    mark: 'trouble',
    description: expect.stringMatching(
      /^otel\.example\.com hasn’t taken anything since 8:12\sAM\. Station keeps trying\.$/,
    ),
  });
  expect(
    monitoringLine(delivery({ traces: failing }), address, NOW).description,
  ).toContain('hasn’t taken everything since');
  expect(
    monitoringLine(delivery({ endpointConfigured: false }), undefined, NOW),
  ).toMatchObject({ mark: 'none', value: 'Off' });
});
