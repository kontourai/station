/** @vitest-environment jsdom */
import {
  resolveTelemetryTier,
  type TelemetryPublisherStatus,
  type TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import type { TelemetryDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const reads = vi.hoisted(() => ({
  delivery: {} as { data?: unknown; isError?: boolean },
  shares: {} as { data?: unknown; isError?: boolean; isLoading?: boolean },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useTelemetryDeliveryStatusQuery: () => reads.delivery,
  useAnswerSharesQuery: () => ({ refetch: vi.fn(), ...reads.shares }),
  useRevokeAnswerShareMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ apiBase: 'https://station.test' }),
}));
// Every row shows, whether or not anything was set up.
vi.mock('../../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ developerToolsEnabled: true }),
}));
vi.mock('../../../../components/InlineLink', () => ({
  InlineLink: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock('../../OfflineReadingSection', () => ({
  OfflineReadingRow: () => null,
}));
vi.mock('../../StationConfigSection', () => ({
  StationConfigSection: () => null,
}));
vi.mock('../../InstallationAnalytics', () => ({
  InstallationAnalytics: () => null,
}));
vi.mock('../SentReports', () => ({ SentReports: () => null }));

import type { TelemetryStatus } from '../../../../hooks/useTelemetryStatus';
import type { AppConfig } from '../../../../types';
import { AnswerSharesSection } from '../../AnswerSharesSection';
import { OwnMonitoringSection } from '../OwnMonitoringSection';
import { PrivacySection } from '../PrivacySection';
import { UsageNumbersSection } from '../UsageNumbersSection';

afterEach(cleanup);

const HOST = 'counts.example.com';
const COLLECTOR = 'https://otel.example.com';

/** Every state the server can report for one receiver, by its own rule. */
const receiverStates = [undefined, 'off', 'lite', 'full'].flatMap((choice) =>
  [true, false].flatMap((address) =>
    (['', 'DNT', 'managed'] as const).flatMap((block) =>
      [true, false].map((confirmed) => {
        const userChoice = choice as TelemetryTier | undefined;
        const state: TelemetryPublisherStatus = {
          ...resolveTelemetryTier({
            userChoice,
            doNotTrack: block === 'DNT' ? '1' : undefined,
            managedOff: block === 'managed',
            hasFullDisclosure: confirmed,
          }),
          ...(userChoice && { userChoice, confirmationTier: userChoice }),
          ...(block === 'managed' && { managedDenial: 'Turned off by Acme.' }),
          endpointConfigured: address,
          fullAvailable: true,
        };
        return {
          state,
          sends: Boolean(
            address && !block && userChoice && userChoice !== 'off',
          ),
          name: `${choice ?? 'nothing'} chosen, ${address ? 'an' : 'no'} address, ${block || 'not blocked'}, Detailed ${confirmed ? '' : 'not '}confirmed`,
        };
      }),
    ),
  ),
);

const sent = { accepted: 1, failed: 0, failingSince: null };
const failing = { ...sent, failingSince: '2026-12-27T08:12:00.000Z' };
/** What the collector can be, and whether it is on. */
const collectorStates: {
  name: string;
  otel: object;
  address?: string;
  on: boolean;
}[] = [
  {
    name: 'no collector',
    otel: { phase: 'unconfigured', endpointConfigured: false },
    on: false,
  },
  {
    name: 'a collector that takes it',
    otel: { phase: 'initialized', endpointConfigured: true, identity: 'ready' },
    address: COLLECTOR,
    on: true,
  },
  {
    name: 'a collector that takes nothing',
    otel: {
      phase: 'initialized',
      endpointConfigured: true,
      identity: 'ready',
      metrics: failing,
      traces: failing,
    },
    address: COLLECTOR,
    on: true,
  },
  {
    name: 'a collector that did not start',
    otel: { phase: 'failed', endpointConfigured: true },
    address: COLLECTOR,
    on: true,
  },
  {
    name: 'a new collector before the restart',
    otel: { phase: 'restart-required', endpointConfigured: true },
    address: COLLECTOR,
    on: true,
  },
  {
    name: 'a collector removed before the restart',
    otel: { phase: 'restart-required', endpointConfigured: true },
    on: false,
  },
  {
    name: 'a collector the organization forbids',
    otel: { phase: 'unconfigured', managedDenial: 'Turned off by Acme.' },
    address: COLLECTOR,
    on: false,
  },
];

const statusOf = (
  publishers: Record<string, TelemetryPublisherStatus>,
): TelemetryStatus => ({ publishers }) as unknown as TelemetryStatus;

function overview(status: TelemetryStatus | undefined, address?: string) {
  const config = { otelTelemetryEndpoint: address } as AppConfig;
  return render(
    <PrivacySection
      status={status}
      statusFailed={false}
      config={config}
      savedConfig={config}
      authority={undefined}
      ownReceiverHost={HOST}
      readOnly={false}
      hrefForSection={(section) => `/settings?view=${section}`}
      onChange={() => {}}
    />,
  );
}
/** What a row of the overview claims. */
function claim(title: string) {
  const row = screen.getByText(title).closest<HTMLElement>('.page-row')!;
  const mark = within(row).getByRole('img').getAttribute('aria-label')!;
  return {
    sends: ['Something is sent', 'Something doesn’t arrive'].includes(mark),
    mark,
    value: row.querySelector('.page-row__status')?.textContent,
    text: row.textContent ?? '',
  };
}
function inner(
  Section: typeof UsageNumbersSection | typeof OwnMonitoringSection,
  status: TelemetryStatus,
  address?: string,
) {
  const config = { otelTelemetryEndpoint: address } as AppConfig;
  return render(
    <Section
      status={status}
      statusFailed={false}
      config={config}
      savedConfig={config}
      authority={undefined}
      onAuthorityRetry={() => {}}
      disclosure={{ events: {}, envelope: '', additionalHost: HOST } as never}
      readOnly={false}
      detailedReviewed={[]}
      onDetailedIntent={() => {}}
      onChange={() => {}}
    />,
  );
}
function delivered(otel: object, product: object = {}) {
  reads.delivery = {
    data: {
      otel: { metrics: sent, traces: sent, ...otel },
      product,
    } as unknown as TelemetryDeliveryStatus,
  };
}

describe('each row of the overview says what the page behind it says', () => {
  test.each(receiverStates)('Usage numbers: $name', ({ state, sends }) => {
    delivered({ phase: 'unconfigured', endpointConfigured: false });
    reads.shares = { data: [] };
    const status = statusOf({ kontour: state });
    overview(status);
    const row = claim('Usage numbers');
    cleanup();
    inner(UsageNumbersSection, status);
    const picked = screen
      .getAllByRole('radio')
      .find((radio) => (radio as HTMLInputElement).checked);
    const says =
      picked !== undefined &&
      picked.getAttribute('aria-label') !== 'Send nothing' &&
      screen.queryByLabelText('Nothing is sent') === null;
    expect(row.sends).toBe(sends);
    expect(says).toBe(sends);
  });

  describe.each(collectorStates)(
    'Your own monitoring, $name',
    ({ otel, address, on }) => {
      // A policy turns off both parts, never one of them.
      const forbidden = 'managedDenial' in otel;
      const possible = receiverStates.filter(
        ({ state }) => (state.reason === 'managed') === forbidden,
      );
      test.each(possible)('$name', ({ state, sends }) => {
        delivered(otel);
        reads.shares = { data: [] };
        const status = statusOf({ operator: state });
        overview(status, address);
        const row = claim('Your own monitoring');
        cleanup();
        inner(OwnMonitoringSection, status, address);
        const collector = screen
          .getByText('Request times and results')
          .closest<HTMLElement>('.page-row')!
          .querySelector('.page-row__status')?.textContent;
        const numbers = screen.getByText(
          /^Usage numbers to your own receiver/,
        ).textContent;
        expect(collector).toBe(on ? 'On' : 'Off');
        expect(/· (Daily report|Detailed)$/.test(numbers ?? '')).toBe(sends);
        expect(row.sends).toBe(on || sends);
        expect(row.value === 'On').toBe(on || sends);
        // Trouble in one part is no claim about the other.
        if (sends) expect(row.text).not.toContain('Nothing');
        // Why nothing goes out is said on both, and on the page only once.
        const held = screen.queryByLabelText('Held back')?.textContent;
        expect(held !== undefined).toBe(
          state.reason === 'DNT' || state.reason === 'managed',
        );
        const chosen = state.userChoice && state.userChoice !== 'off';
        expect(numbers?.endsWith('· No address') ?? false).toBe(
          Boolean(
            chosen &&
              !state.endpointConfigured &&
              state.reason !== 'DNT' &&
              state.reason !== 'managed',
          ),
        );
        if (held && !on) expect(row.text).toContain(held);
        if (held && on) expect(held).not.toContain('nothing is sent');
        if (held) expect(screen.getAllByText(held)).toHaveLength(1);
      });
    },
  );

  test.each([
    ['no link', [], false],
    ['a live link', ['active'], false],
    ['only old links', ['expired', 'revoked'], false],
    ['live and old links', ['active', 'expired', 'active'], false],
    ['links that can’t be read again', ['active'], true],
  ] as const)('Links to your answers: %s', (_name, states, isError) => {
    delivered({ phase: 'unconfigured', endpointConfigured: false });
    reads.shares = {
      isError,
      data: states.map((state, index) => ({
        id: `share-0000000${index}`,
        turnId: `turn-0000000${index}`,
        state,
        createdAt: '2026-12-27T08:00:00.000Z',
        expiresAt: '2027-01-27T08:00:00.000Z',
      })),
    };
    overview(statusOf({}));
    const row = claim('Links to your answers');
    cleanup();
    render(<AnswerSharesSection />);
    const live = screen.queryAllByText('Live').length;
    expect(row.sends).toBe(live > 0);
    expect(row.value).toBe(isError ? undefined : live ? String(live) : 'None');
  });

  test.each(receiverStates)(
    'an app’s own row, which has no page behind it: $name',
    ({ state, sends }) => {
      if (state.endpointConfigured === false) return;
      delivered({ phase: 'unconfigured', endpointConfigured: false });
      reads.shares = { data: [] };
      // An app sends nothing until somebody turns it on.
      const app =
        state.userChoice || ['DNT', 'managed'].includes(state.reason)
          ? state
          : { ...state, tier: 'off' as const, reason: 'policy' as const };
      overview(statusOf({ 'publisher:acme/notes': app }));
      const row = claim('Reports of the app acme/notes');
      expect(row.sends).toBe(sends);
      if (state.reason === 'DNT') expect(row.text).toContain('Do Not Track');
      if (state.reason === 'managed') expect(row.text).toContain('Acme');
    },
  );
});

test('the found case: only the own receiver gets the daily report', () => {
  delivered({ phase: 'unconfigured', endpointConfigured: false });
  reads.shares = { data: [] };
  const lite = { userChoice: 'lite', confirmationTier: 'lite' } as const;
  overview(
    statusOf({
      kontour: {
        ...lite,
        tier: 'lite',
        reason: 'user',
        endpointConfigured: false,
      },
      operator: {
        ...lite,
        tier: 'lite',
        reason: 'user',
        endpointConfigured: true,
      },
    }),
  );
  expect(claim('Your own monitoring')).toMatchObject({
    mark: 'Something is sent',
    value: 'On',
    text: expect.stringContaining(`Daily report to ${HOST}`),
  });
  expect(claim('Usage numbers')).toMatchObject({
    mark: 'Nothing is sent',
    value: 'Off',
    text: expect.stringContaining('This build can’t send any to Kontour'),
  });
});

test('nothing is called off before both parts were read', () => {
  reads.delivery = {};
  reads.shares = {};
  overview(undefined);
  expect(claim('Your own monitoring')).toMatchObject({
    mark: 'Not read yet',
    value: undefined,
  });
});
