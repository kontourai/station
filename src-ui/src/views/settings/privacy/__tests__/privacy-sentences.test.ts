import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DETAILED_EVENT_WORDS,
  PRODUCT_TELEMETRY_ENVELOPE,
  STATION_DAILY_FIELDS,
  type TelemetryPublisherStatus,
  USAGE_TELEMETRY_EVENTS,
} from '@kontourai/station-contracts/product-telemetry';
import type { TelemetryDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { expect, test } from 'vitest';
import { DAILY_REPORT_WORDS } from '../../../../components/UsageSharingChoices';
import {
  collectorLine,
  KONTOUR_DAILY_SENTENCE,
  kontourLine,
  linksLine,
} from '../privacy-sentences';

const NOW = new Date(2026, 11, 26, 10, 0).getTime();
const today = (hour: number, minute: number) =>
  new Date(2026, 11, 26, hour, minute).toISOString();

const READ_AGAIN =
  'What is sent has changed. Read the sentences in privacy-sentences.ts, UsageSharingChoices.tsx and the notice in packages/shared/src/product-telemetry.ts: are they still true to the letter? If the answer to "may this be sent?" could change, raise LITE_DISCLOSURE_WORDING_REVISION or FULL_DISCLOSURE_WORDING_REVISION.';

test('the privacy policy lists what Settings lists, line by line', () => {
  const policy = readFileSync(
    resolve(import.meta.dirname, '../../../../../../docs/privacy-policy.md'),
    'utf8',
  );
  const listed = policy
    .split('## What usage numbers hold')[1]
    ?.split('\n## ')[0]
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2));
  expect(listed).toEqual([
    ...Object.values(DAILY_REPORT_WORDS),
    ...Object.values(DETAILED_EVENT_WORDS),
  ]);
});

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
  expect(DETAILED_EVENT_WORDS, READ_AGAIN).toMatchSnapshot('words');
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
  [{}, 'none', 'Nothing is sent until you choose', 'Choose'],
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
    undefined,
    'Off',
  ],
  [
    { tier: 'off', userChoice: 'lite', reason: 'DNT' },
    'none',
    'Do Not Track is on',
    'Off',
  ],
  [
    { userChoice: 'lite', endpointConfigured: false },
    'none',
    'This build can’t send any to Kontour',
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

test('a row claims nothing before it was read, and says so when it could not be', () => {
  for (const line of [
    kontourLine(undefined),
    linksLine(undefined),
    collectorLine(undefined, 'https://otel.example.com', NOW),
  ])
    expect(line).toEqual({ mark: 'unread' });
  for (const line of [
    kontourLine(undefined, true),
    linksLine(undefined, true),
    collectorLine(undefined, 'https://otel.example.com', NOW, true),
  ])
    expect(line).toEqual({
      mark: 'unread',
      description: 'Station couldn’t read this',
    });
});

test('links count only while they work', () => {
  expect(linksLine([{ state: 'expired' }])).toEqual({
    mark: 'none',
    value: 'None',
  });
  expect(linksLine([{ state: 'active' }, { state: 'revoked' }])).toEqual({
    mark: 'out',
    value: '1',
    description: 'Anyone with a link can read that answer',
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
  expect(collectorLine(delivery({}), address, NOW)).toEqual({
    mark: 'out',
    value: 'On',
    description: 'To otel.example.com',
  });
  expect(
    collectorLine(
      delivery({ metrics: failing, traces: failing }),
      address,
      NOW,
    ),
  ).toMatchObject({
    mark: 'trouble',
    description: expect.stringMatching(/^Nothing taken since 8:12\sAM$/),
  });
  expect(
    collectorLine(delivery({ traces: failing }), address, NOW).description,
  ).toContain('Not everything taken since');
  expect(
    collectorLine(delivery({ endpointConfigured: false }), undefined, NOW),
  ).toMatchObject({ mark: 'none', value: 'Off' });
});
