/** @vitest-environment jsdom */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Hono } from 'hono';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const build = vi.hoisted(() => ({ endpoint: '' }));
vi.mock(
  '../../../../../../src-server/domain/telemetry-build-constants.js',
  () => ({
    get STATION_AUTHOR_TELEMETRY_ENDPOINT() {
      return build.endpoint;
    },
  }),
);

const bridge = vi.hoisted(() => ({
  request: vi.fn(),
  save: vi.fn(),
  config: {} as AppConfig,
}));
vi.mock('@kontourai/station-sdk', () => ({
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  mutateJson: (url: string, method: string, _options: unknown, body: unknown) =>
    bridge.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  authenticatedFetch: (url: string, init?: RequestInit) =>
    bridge.request(url, init),
  useConfigQuery: () => ({ data: bridge.config }),
  useUpdateConfigMutation: () => ({
    isPending: false,
    mutate: (
      value: AppConfig,
      handlers: {
        onSuccess: (result: unknown) => void;
        onError: (error: unknown) => void;
      },
    ) => bridge.save(value).then(handlers.onSuccess, handlers.onError),
  }),
}));
vi.mock('../../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../../contexts/RecoveryQueryBoundary', () => ({
  useOptionalRecoveryScope: () => null,
}));
vi.mock('../../../../../../src-server/telemetry/metrics.js', () => ({
  configOps: { add: vi.fn() },
  usageTelemetryOutcomes: { add: vi.fn() },
}));

// Server owners compile in their own lane; load the real fixture without
// adding the server-only dependency graph to the browser typecheck.
const serverModule = (path: string) => `../../../../../../src-server/${path}`;
const { withOperatorPrincipal } = await import(
  serverModule('__test-utils__/operator-principal.js')
);
const { trackTempDirs } = await import(
  serverModule('__test-utils__/temp-dirs.js')
);
const { ConfigLoader } = await import(serverModule('domain/config-loader.js'));
const { createUsageTelemetryDisclosureRoutes } = await import(
  serverModule('routes/operations/usage-telemetry-disclosure.js')
);
const { createConfigRoutes } = await import(
  serverModule('routes/system/config.js')
);
const { UsageTelemetryService } = await import(
  serverModule('services/usage-telemetry-service.js')
);
const { createLogger } = await import(serverModule('utils/logger.js'));
const { setRuntimeAuthenticatedRequestPrincipal } = await import(
  serverModule('security/runtime-request-security.js')
);
const { setGrantedPairingScope } = await import(
  serverModule('security/pairing-route-scopes.js')
);

import { SHARING_LABELS } from '../../../../components/UsageSharingChoices';
import { useTelemetryStatus } from '../../../../hooks/useTelemetryStatus';
import {
  usageSharingChoiceAuthority,
  useUsageSharing,
} from '../../../../hooks/useUsageSharing';
import { SentReports } from '../SentReports';
import { ReceiverChoice } from '../UsageNumbersSection';

const makeTempDir = trackTempDirs();

async function publisherFixture(
  doNotTrack?: string,
  endpointFromEnv?: string,
  options: {
    choices?: AppConfig['telemetryTier'];
    endpoint?: false;
    /**
     * Serve both routes to a credential holding this pairing scope instead of
     * the operator, through the runtime's own principal and scope seams, and
     * let the disclosure report that caller's capabilities.
     */
    callerScope?: string;
    /** The operator's destination policy (`telemetryPublisherPolicy`). */
    policy?: AppConfig['telemetryPublisherPolicy'];
  } = {},
) {
  const home = makeTempDir('station-telemetry-ui-');
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  bridge.config = await loader.updateAppConfig({
    telemetryTier: options.choices ?? { operator: 'lite', kontour: 'lite' },
    ...(options.policy ? { telemetryPublisherPolicy: options.policy } : {}),
    ...(endpointFromEnv || options.endpoint === false
      ? {}
      : { productTelemetryEndpoint: 'https://receiver.test/events' }),
  });
  const sent: unknown[] = [];
  const tiersAtSend: string[] = [];
  const logger = createLogger({ name: 'telemetry-ui-routes', level: 'error' });
  const env: NodeJS.ProcessEnv = doNotTrack ? { DO_NOT_TRACK: doNotTrack } : {};
  if (endpointFromEnv) env.STATION_PRODUCT_TELEMETRY_ENDPOINT = endpointFromEnv;
  const service = new UsageTelemetryService({
    homeDir: home,
    appConfig: bridge.config,
    version: '1.2.3',
    logger,
    env,
    fetch: async (_url: string, init: RequestInit) => {
      tiersAtSend.push((await loader.loadAppConfig()).telemetryTier?.operator);
      sent.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    },
  });
  const app = new Hono();
  const callerScope = options.callerScope;
  if (callerScope)
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'paired-device-credential',
        authority: 'device-credential',
        source: 'bearer',
        deviceId: 'paired-device',
        deviceKind: 'device',
      });
      setGrantedPairingScope(c, callerScope);
      await next();
    });
  app.route(
    '/config',
    withOperatorPrincipal(
      createConfigRoutes(
        loader,
        logger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (
          updated: AppConfig,
          via?: Parameters<typeof service.refreshLiteConfirmations>[0],
        ) => {
          service.reconfigure(updated);
          if (via) await service.refreshLiteConfirmations(via);
        },
        (publisher: 'kontour' | 'operator', reason: 'privacy' | 'skip') =>
          service.recordTierLowering(publisher, reason),
        () => service.canSaveAuthorFull(),
      ),
    ),
  );
  app.route(
    '/api/usage-telemetry',
    createUsageTelemetryDisclosureRoutes(
      service,
      callerScope
        ? {
            authorizeCredential: () => true,
            resolveGrantedScope: () => callerScope,
            verifyOperatorCredential: () => false,
          }
        : undefined,
    ),
  );
  bridge.request.mockImplementation((url: string, init?: RequestInit) =>
    app.request(new URL(url).pathname + new URL(url).search, init),
  );
  bridge.save.mockImplementation(async (config: AppConfig) => {
    const response = await app.request('/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    bridge.config = result.data;
    return result;
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { home, loader, service, client, sent, tiersAtSend, env };
}

beforeEach(() => {
  bridge.request.mockClear();
  bridge.save.mockClear();
  build.endpoint = '';
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Both receivers' choices, saved the way Settings saves a change. */
function Choices() {
  const sharing = useUsageSharing();
  const status = useTelemetryStatus();
  const [config, setConfig] = useState<Partial<AppConfig>>(bridge.config);
  if (!sharing.settled || !status.data) return null;
  const common = {
    status: status.data,
    statusFailed: false,
    config,
    savedConfig: bridge.config,
    authority: usageSharingChoiceAuthority(sharing),
    onAuthorityRetry: () => {},
    disclosure: sharing.data,
    readOnly: false,
    detailedReviewed: [],
    onDetailedIntent: () => {},
  };
  return (['kontour', 'operator'] as const).map((receiver) => (
    <ReceiverChoice
      key={receiver}
      {...common}
      receiver={receiver}
      label={receiver}
      onChange={(next) => {
        setConfig(next);
        void bridge.save({
          telemetryTier: { [receiver]: next.telemetryTier?.[receiver] },
        });
      }}
    />
  ));
}
function mountChoices(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <Choices />
    </QueryClientProvider>,
  );
}
const group = (receiver: string) =>
  screen.findByRole('group', { name: receiver });
const marked = (of: HTMLElement) =>
  within(of)
    .getAllByRole('radio')
    .filter((radio) => (radio as HTMLInputElement).checked)
    .map((radio) => radio.getAttribute('aria-label'));
const TIERS = ['off', 'lite', 'full'] as const;

test.each(
  TIERS.flatMap((kontour) => TIERS.map((operator) => ({ kontour, operator }))),
)(
  'both saved choices show and stay exactly as they are (Kontour $kontour, own receiver $operator)',
  async (choices) => {
    build.endpoint = 'https://telemetry.example.test/v1/lite/station';
    const { client, loader } = await publisherFixture(undefined, undefined, {
      choices,
    });
    const view = mountChoices(client);
    try {
      // Kontour's receiver takes only the daily report, so that is what is
      // sent there and what the page says.
      expect(marked(await group('kontour'))).toEqual([
        SHARING_LABELS[choices.kontour === 'full' ? 'lite' : choices.kontour],
      ]);
      expect(marked(await group('operator'))).toEqual([
        SHARING_LABELS[choices.operator],
      ]);
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(bridge.save).not.toHaveBeenCalled();
      expect((await loader.loadAppConfig()).telemetryTier).toEqual(choices);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('a choice for one receiver leaves the other one alone, through the real route', async () => {
  build.endpoint = 'https://telemetry.example.test/v1/lite/station';
  const { client, loader } = await publisherFixture(undefined, undefined, {
    choices: { kontour: 'lite', operator: 'off' },
  });
  const view = mountChoices(client);
  try {
    fireEvent.click(
      within(await group('kontour')).getByRole('radio', {
        name: SHARING_LABELS.off,
      }),
    );
    await waitFor(async () =>
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({
        kontour: 'off',
        operator: 'off',
      }),
    );
    fireEvent.click(
      within(await group('operator')).getByRole('radio', {
        name: SHARING_LABELS.lite,
      }),
    );
    await waitFor(async () =>
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({
        kontour: 'off',
        operator: 'lite',
      }),
    );
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('nothing is marked while nobody has chosen, and Detailed shows only where it can be sent', async () => {
  build.endpoint = 'https://telemetry.example.test/v1/lite/station';
  const { client, loader } = await publisherFixture(undefined, undefined, {
    choices: {},
  });
  const view = mountChoices(client);
  try {
    expect(marked(await group('kontour'))).toEqual([]);
    expect(marked(await group('operator'))).toEqual([]);
    expect(
      within(await group('kontour')).queryByRole('radio', {
        name: SHARING_LABELS.full,
      }),
    ).toBeNull();
    expect(
      within(await group('operator')).getByRole('radio', {
        name: SHARING_LABELS.full,
      }),
    ).toBeTruthy();
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('Detailed that nobody confirmed says that only the daily report is sent', async () => {
  const { client, loader } = await publisherFixture(undefined, undefined, {
    choices: { kontour: 'off', operator: 'full' },
  });
  const view = mountChoices(client);
  try {
    expect(
      await screen.findByText(
        'Detailed isn’t confirmed, so only the daily report is sent',
      ),
    ).toBeTruthy();
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test.each([
  {
    caller: 'read-only',
    callerScope: pairingScopePresetString('read-only'),
    enabled: { off: false, lite: false, full: false },
    limit: 'This is chosen on the computer Station runs on.',
  },
  {
    caller: 'standard',
    callerScope: pairingScopePresetString('standard'),
    enabled: { off: true, lite: true, full: false },
    limit:
      'This device can keep the choice or send less. Sending more is chosen on the computer Station runs on.',
  },
])(
  'a $caller paired device is offered exactly what the route accepts',
  async ({ callerScope, enabled, limit }) => {
    const { client, loader } = await publisherFixture(undefined, undefined, {
      callerScope,
    });
    const view = mountChoices(client);
    try {
      const own = await group('operator');
      for (const tier of TIERS)
        expect(
          within(own).getByRole('radio', { name: SHARING_LABELS[tier] }),
          tier,
        ).toHaveProperty('disabled', !enabled[tier]);
      expect(
        screen
          .getAllByTestId('usage-sharing-limit')
          .map((line) => line.textContent),
      ).toEqual([limit, limit]);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('the record shows what was sent word for word, never what was not, and only for its receiver', async () => {
  const { client, loader, home } = await publisherFixture();
  const entry = {
    publisher: 'operator',
    tier: 'lite',
    recordedAt: new Date().toISOString(),
    outcome: 'sent',
    reason: 'acknowledged',
  };
  await writeFile(
    join(home, 'config', 'telemetry-outbox.json'),
    JSON.stringify([
      ...Array.from({ length: 55 }, (_, index) => ({
        ...entry,
        payload: { event: 'station_daily', event_id: `sent-${index}` },
      })),
      {
        ...entry,
        publisher: 'kontour',
        payload: { secret: 'other-receiver-payload' },
      },
      {
        ...entry,
        outcome: 'dropped',
        reason: 'transport',
        payload: { secret: 'not-sent-must-not-render' },
      },
    ]),
  );
  const view = render(
    <QueryClientProvider client={client}>
      <SentReports receiver="operator" />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Show the reports' }),
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(50);
    expect(screen.getByText(/Didn’t arrive/)).toBeTruthy();
    const opened = view.container.querySelectorAll('details[open]');
    expect(opened).toHaveLength(1);
    expect(opened[0].textContent).toContain('sent-54');
    expect(view.container.textContent).not.toContain('not-sent-must-not');
    expect(view.container.textContent).not.toContain('other-receiver');
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});
