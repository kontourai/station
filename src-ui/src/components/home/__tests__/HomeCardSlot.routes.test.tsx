/** @vitest-environment jsdom */
import { pairingScopePresetString } from '@kontourai/station-contracts';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ExistingSetupImportPreview } from '@kontourai/station-sdk/setup-imports';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { LocaleProvider } from '../../../i18n/LocaleContext';

const mobile = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: mobile }));

/** The start picture, still showing until a test ends it. */
const startup = vi.hoisted(() => ({
  active: false,
  ended: new Set<() => void>(),
}));
vi.mock('../../../lib/startup-presentation', async (load) => ({
  ...(await load<typeof import('../../../lib/startup-presentation')>()),
  initialStartupIsActive: () => startup.active,
  afterInitialStartup: (run: () => void) => {
    startup.ended.add(run);
    return () => startup.ended.delete(run);
  },
}));

const build = vi.hoisted(() => ({ endpoint: '' }));
vi.mock(
  '../../../../../src-server/domain/telemetry-build-constants.js',
  () => ({
    get STATION_AUTHOR_TELEMETRY_ENDPOINT() {
      return build.endpoint;
    },
  }),
);

const bridge = vi.hoisted(() => ({
  request: vi.fn(),
  config: {} as AppConfig,
}));
const imports = vi.hoisted(() => ({
  preview: vi.fn(),
  prompts: {
    id: 'codex-preview',
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2026-12-01T00:15:00.000Z',
    entries: ['review', 'ship'].map((skillName) => ({
      id: skillName,
      name: `${skillName}.md`,
      size: 32,
      digest: 'a'.repeat(64),
      skillName,
      collision: false,
      warnings: [],
    })),
    excluded: {},
    warnings: [],
  } satisfies ExistingSetupImportPreview,
  result: { data: undefined, isLoading: false } as {
    data: Array<{ id: string; available: boolean }> | undefined;
    isLoading: boolean;
  },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  getJson: vi.fn(),
  mutateJson: (url: string, method: string, _options: unknown, body: unknown) =>
    bridge.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  authenticatedFetch: (url: string, init?: RequestInit) =>
    bridge.request(url, init),
  useConfigQuery: () => ({ data: bridge.config }),
  useUpdateConfigMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useSkillsQuery: () => ({
    data: [{ id: 'review', name: 'Review' }, { id: 'ship' }],
    isLoading: false,
    isSuccess: true,
  }),
}));
vi.mock('@kontourai/station-sdk/setup-imports-query', () => ({
  useSetupImportSourcesQuery: () => imports.result,
  useCreateSetupImportPreviewMutation: () => ({
    mutate: imports.preview,
    data: imports.prompts,
  }),
  useReviewSetupImportTargetsMutation: () => ({ isPending: false }),
  useApplySetupImportMutation: () => ({ isPending: false }),
  useRollbackSetupImportMutation: () => ({ isPending: false }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../contexts/RecoveryQueryBoundary', () => ({
  useOptionalRecoveryScope: () => null,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ hostName: 'Studio Mac' }),
}));
vi.mock('../../../../../src-server/telemetry/metrics.js', () => ({
  configOps: { add: vi.fn() },
  usageTelemetryOutcomes: { add: vi.fn() },
}));

// Server owners compile in their own lane; load the real fixture without
// adding the server-only dependency graph to the browser typecheck.
const serverModule = (path: string) => `../../../../../src-server/${path}`;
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
const { TelemetryLocalState } = await import(
  serverModule('services/telemetry-local-state.js')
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

import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { resetHomeCardDismissals } from '../../../utils/home-card-dismissals';
import { HomeCardSlot } from '../HomeCardSlot';

const makeTempDir = trackTempDirs();
/** A choice the person has confirmed: saved, so a send rests on it. */
const CONFIRMED = { operator: 'lite', kontour: 'lite' } as const;

async function hostFixture(
  options: {
    /** What the person saved; absent is a host where nothing is saved yet. */
    choices?: AppConfig['telemetryTier'];
    /** Serve the caller as a paired device holding this pairing scope. */
    callerScope?: string;
    /** Kontour has a destination: Lite-only, as an official build has, or Detailed-capable. */
    authorEndpoint?: 'lite' | 'full';
    /** The additional destination has no address (default: it has one). */
    noOperatorEndpoint?: boolean;
    /** Kontour's Detailed disclosure has been acknowledged. */
    confirmKontour?: boolean;
    /** The host runs with Do Not Track on. */
    doNotTrack?: boolean;
    /** The operator's Detailed disclosure has been acknowledged. */
    confirmDetailed?: boolean;
  } = {},
) {
  if (options.authorEndpoint)
    build.endpoint = `https://telemetry.example.test/v1/${options.authorEndpoint}/station`;
  const home = makeTempDir('station-home-card-');
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  bridge.config = await loader.updateAppConfig({
    ...(options.choices ? { telemetryTier: options.choices } : {}),
    ...(options.noOperatorEndpoint
      ? {}
      : { productTelemetryEndpoint: 'https://receiver.test/events' }),
  });
  const sent: Array<{ url: string; body: unknown }> = [];
  const logger = createLogger({ name: 'home-card-routes', level: 'error' });
  const service = new UsageTelemetryService({
    homeDir: home,
    appConfig: bridge.config,
    configStore: loader,
    version: '1.2.3',
    logger,
    // A desktop start waits for the app's notice instead of printing its own.
    env: {
      STATION_STDOUT_HANDSHAKE: '1',
      ...(options.doNotTrack ? { DO_NOT_TRACK: '1' } : {}),
    },
    fetch: async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    },
  });
  if (options.confirmDetailed)
    await service.acknowledgeDisclosure(
      (await service.disclosure()).inventoryRevision,
      'operator',
    );
  if (options.confirmKontour)
    await service.acknowledgeDisclosure(
      (await service.disclosure('kontour')).inventoryRevision,
      'kontour',
      (await service.disclosure('kontour')).destination,
    );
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
          confirmation?: Parameters<typeof service.refreshLiteConfirmations>[0],
        ) => {
          service.reconfigure(updated);
          // As the runtime does: a saved choice is what a send rests on.
          if (confirmation)
            await service.refreshLiteConfirmations(confirmation);
        },
        (publisher: 'kontour' | 'operator', reason: 'privacy' | 'skip') =>
          service.recordTierLowering(publisher, reason),
        () => service.canSaveAuthorFull(),
        undefined,
        undefined,
        (request: Parameters<typeof service.beginConsent>[0]) =>
          service.beginConsent(request),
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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { home, loader, service, client, sent };
}

type Host = Awaited<ReturnType<typeof hostFixture>>;

function mount(host: Host, props: { fresh?: boolean; language?: 'ja' } = {}) {
  const onNavigate = vi.fn();
  const view = render(
    <QueryClientProvider client={host.client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'station-under-test',
          observation: null,
        }}
      >
        <LocaleProvider language={props.language}>
          <HomeCardSlot fresh={props.fresh ?? true} onNavigate={onNavigate} />
        </LocaleProvider>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );
  return { view, onNavigate };
}

async function finish(host: Host, view: { unmount: () => void }) {
  view.unmount();
  host.client.clear();
  host.loader.dispose();
  await host.service.shutdown();
}

/**
 * Count a day, then ask the host to send what is due, as it would the next
 * morning: Detailed events now, and yesterday's report after the clock moves
 * on. The host was already up the day before, when its own daily
 * step confirms a saved choice: only the days after an answer are reported.
 * What reached the transport is in `host.sent`.
 */
async function deliver(host: Host) {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const base = Date.UTC(2026, 10, 20, 10);
    vi.setSystemTime(new Date(base - 86_400_000));
    await host.service.flushDaily();
    vi.setSystemTime(new Date(base));
    await host.service.stationStarted();
    // A day with no observed use sends nothing, whatever is confirmed.
    await host.service.track('client_connected', {
      surface: 'web',
      device_class: 'other',
      version: 'custom',
    });
    await host.service.flush();
    vi.setSystemTime(new Date(base + 86_400_000));
    await host.service.flushDaily();
  } finally {
    vi.useRealTimers();
  }
}
const sentTo = (host: Host, part: string) =>
  host.sent.filter((entry) => entry.url.includes(part));

const CARDS = ['usage-numbers-card', 'codex-import-offer', 'apps-tip'] as const;
const shown = () => CARDS.filter((id) => screen.queryByTestId(id));
// The path decides, not the query: a choice is confirmed with `?telemetryConfirmation=`.
const pathOf = (url: unknown) => new URL(String(url)).pathname;
const calls = (suffix: string) =>
  bridge.request.mock.calls.filter(([url]) => pathOf(url).endsWith(suffix));
const available = (codexPrompts: boolean) => {
  imports.result = {
    data: [{ id: 'codex-prompts', available: codexPrompts }],
    isLoading: false,
  };
};

beforeEach(() => {
  mobile.mockReturnValue(true);
  bridge.request.mockClear();
  imports.preview.mockClear();
  resetHomeCardDismissals();
  build.endpoint = '';
  available(true);
  // The notice is recorded only from a prompt the person can see; jsdom lays
  // nothing out, so give every element a box on screen.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 100,
    bottom: 300,
    height: 200,
    left: 0,
    right: 390,
    width: 390,
    x: 0,
    y: 100,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const CLOSE = 'Close without choosing';
const question = () => screen.findByTestId('usage-numbers-card');
const puts = () =>
  calls('/config/app').filter(([, init]) => init?.method === 'PUT');
/** Home once everything it reads has answered. */
async function settled(host: Host) {
  await waitFor(() => expect(host.client.isFetching()).toBe(0));
}

test('the question marks nothing, leaves the focus where it is, and says who gets what', async () => {
  startup.active = true;
  const box = document.createElement('textarea');
  document.body.append(box);
  const host = await hostFixture({ authorEndpoint: 'lite' });
  const { view } = mount(host);
  try {
    const card = await question();
    box.focus();
    startup.active = false;
    for (const run of [...startup.ended]) run();
    expect(document.activeElement).toBe(box);
    expect(card.textContent).toContain(
      'Nothing is sent until you choose.If you say yes, Kontour and your own receiver (receiver.test) get a small report for each day you use Station.',
    );
    expect(card.textContent?.toLowerCase()).not.toContain('anonymous');
    expect(within(card).queryAllByRole('radio')).toEqual([]);
    // Two answers of the same weight; Start keeps the one filled primary.
    for (const name of ['Send nothing', 'Send the daily report'])
      expect(
        within(card)
          .getByRole('button', { name })
          .classList.contains('button--secondary'),
      ).toBe(true);
  } finally {
    startup.active = false;
    startup.ended.clear();
    box.remove();
    await finish(host, view);
  }
});

test('the list of what a report holds has a plain line for every field', async () => {
  const host = await hostFixture({ authorEndpoint: 'lite' });
  const { view } = mount(host);
  try {
    const card = await question();
    expect(within(card).queryByText(/kind of processor/)).toBeNull();
    fireEvent.click(
      within(card).getByRole('button', { name: 'What’s in a report' }),
    );
    expect(within(card).getByText('The kind of processor')).toBeTruthy();
    expect(card.textContent).toContain('sees your network address');
  } finally {
    await finish(host, view);
  }
});

test('only one card shows, and closing each one reveals the next, once', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-numbers-card');
    expect(shown()).toEqual(['usage-numbers-card']);

    fireEvent.click(screen.getByRole('button', { name: CLOSE }));
    await screen.findByTestId('codex-import-offer');
    expect(shown()).toEqual(['codex-import-offer']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss the Codex prompts offer' }),
    );
    await screen.findByTestId('apps-tip');
    expect(shown()).toEqual(['apps-tip']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss the apps tip' }),
    );
    await waitFor(() => expect(shown()).toEqual([]));

    // Closed cards stay closed on a later visit.
    view.unmount();
    const again = mount(host);
    await waitFor(() => expect(host.client.isFetching()).toBe(0));
    expect(shown()).toEqual([]);
    again.view.unmount();
  } finally {
    await finish(host, { unmount: () => {} });
  }
});

test.each([true, false])(
  'only phones need the apps tip after the question (mobile %s)',
  async (isMobile) => {
    mobile.mockReturnValue(isMobile);
    available(false);
    const host = await hostFixture();
    const { view } = mount(host);
    try {
      await screen.findByTestId('usage-numbers-card');
      fireEvent.click(screen.getByRole('button', { name: CLOSE }));
      await waitFor(() =>
        expect(shown()).toEqual(isMobile ? ['apps-tip'] : []),
      );
    } finally {
      await finish(host, view);
    }
  },
);

test('a refused Codex prompts check, as for anyone but the operator, offers nothing', async () => {
  imports.result = { data: undefined, isLoading: false };
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-numbers-card');
    fireEvent.click(screen.getByRole('button', { name: CLOSE }));
    await screen.findByTestId('apps-tip');
    expect(screen.queryByTestId('codex-import-offer')).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test('closing the question is no answer: nothing is chosen or sent, and it does not come back, on any device', async () => {
  const host = await hostFixture();
  const { view } = mount(host, { fresh: false });
  try {
    await question();
    fireEvent.click(screen.getByRole('button', { name: CLOSE }));
    await waitFor(() => expect(shown()).toEqual([]));
    await waitFor(async () =>
      expect(
        Object.keys((await host.service.telemetryStatus()).liteNotices),
      ).toEqual(['operator']),
    );
    expect(puts()).toEqual([]);
    expect((await host.loader.loadAppConfig()).telemetryTier).toBeUndefined();
    expect((await host.service.telemetryStatus()).liteConfirmations).toEqual(
      {},
    );
    await deliver(host);
    expect(host.sent, 'a closed question let a report leave').toEqual([]);
    view.unmount();

    // Another device or browser has no memory of its own; Station's holds.
    for (const memory of ['this browser', 'another one']) {
      if (memory === 'another one') resetHomeCardDismissals();
      host.client.clear();
      const again = mount(host, { fresh: false });
      await settled(host);
      expect(shown(), memory).toEqual([]);
      again.view.unmount();
    }
  } finally {
    await finish(host, { unmount: () => {} });
  }
});

test('a close that Station cannot note still holds in this browser', async () => {
  const host = await hostFixture();
  const { view } = mount(host, { fresh: false });
  try {
    await question();
    const real = bridge.request.getMockImplementation()!;
    bridge.request.mockImplementation((url: string, init?: RequestInit) =>
      pathOf(url).endsWith('/lite-notices')
        ? Promise.reject(new TypeError('offline'))
        : real(url, init),
    );
    fireEvent.click(screen.getByRole('button', { name: CLOSE }));
    await waitFor(() => expect(shown()).toEqual([]));
    view.unmount();
    host.client.clear();
    const again = mount(host, { fresh: false });
    await settled(host);
    expect(shown()).toEqual([]);
    again.view.unmount();
  } finally {
    await finish(host, { unmount: () => {} });
  }
});

test('a yes is saved and lets only the days after it go', async () => {
  const host = await hostFixture();
  const { view } = mount(host, { fresh: false });
  try {
    await question();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send the daily report' }),
    );
    await waitFor(() => expect(shown()).toEqual([]));
    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      operator: 'lite',
    });
    expect(
      (await host.service.telemetryStatus()).liteConfirmations.operator,
    ).toMatchObject({ tier: 'lite', via: 'onboarding' });
    await deliver(host);
    expect(sentTo(host, 'receiver.test')).toHaveLength(1);
  } finally {
    await finish(host, view);
  }
});

test('a no is saved, sends nothing, and is not asked again', async () => {
  const host = await hostFixture();
  const { view } = mount(host, { fresh: false });
  try {
    await question();
    fireEvent.click(screen.getByRole('button', { name: 'Send nothing' }));
    await waitFor(() => expect(shown()).toEqual([]));
    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      operator: 'off',
    });
    view.unmount();
    resetHomeCardDismissals();
    host.client.clear();
    const again = mount(host, { fresh: false });
    await settled(host);
    expect(shown()).toEqual([]);
    again.view.unmount();
    await deliver(host);
    expect(host.sent).toEqual([]);
  } finally {
    await finish(host, { unmount: () => {} });
  }
});

test('only the receiver nobody has answered for is asked about, and the other answer stays', async () => {
  const host = await hostFixture({
    choices: { operator: 'off' },
    authorEndpoint: 'lite',
  });
  const { view } = mount(host, { fresh: false });
  try {
    expect((await question()).textContent).toContain(
      'Nothing is sent until you choose.If you say yes, Kontour gets a small report for each day',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Send the daily report' }),
    );
    await waitFor(() => expect(shown()).toEqual([]));
    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      kontour: 'lite',
      operator: 'off',
    });
  } finally {
    await finish(host, view);
  }
});

test.each([
  [undefined, 'Nothing is sent to Kontour until you choose.'],
  ['ja', '選択するまで、Kontour には何も送信されません。'],
] as const)(
  'a prior recipient keeps getting reports while consent for Kontour is pending (%s)',
  async (language, disclosure) => {
    const host = await hostFixture({
      choices: { operator: 'lite' },
      authorEndpoint: 'lite',
    });
    await host.service.refreshLiteConfirmations({
      via: 'settings',
      publishers: ['operator'],
    });
    const { view } = mount(host, { fresh: false, language });
    try {
      const card = await question();
      await waitFor(() => expect(card.textContent).toContain(disclosure));
      if (language === 'ja') {
        expect(card.textContent).toContain(
          'Station を使用した日ごとに、Kontour に短いレポートが送信されます。',
        );
      }
      expect(puts()).toEqual([]);
    } finally {
      await finish(host, view);
    }
  },
);

test.each([
  ['a yes', { choices: CONFIRMED, authorEndpoint: 'lite' }],
  [
    'a no',
    { choices: { operator: 'off', kontour: 'off' }, authorEndpoint: 'lite' },
  ],
  ['Do Not Track', { doNotTrack: true, authorEndpoint: 'lite' }],
  ['nowhere to send anything', { noOperatorEndpoint: true }],
] as const)(
  'nothing is asked after %s, not even on a first Home',
  async (_state, options) => {
    const host = await hostFixture(
      options as Parameters<typeof hostFixture>[0],
    );
    const { view } = mount(host, { fresh: true });
    try {
      await screen.findByTestId('codex-import-offer');
      await settled(host);
      expect(shown()).toEqual(['codex-import-offer']);
    } finally {
      await finish(host, view);
    }
  },
);

test('an official build has a receiver of its own, so it still asks', async () => {
  const host = await hostFixture({
    noOperatorEndpoint: true,
    authorEndpoint: 'lite',
  });
  const { view } = mount(host);
  try {
    expect((await question()).textContent).toContain('If you say yes, Kontour');
  } finally {
    await finish(host, view);
  }
});

test('a yes given to the word “anonymous” is asked about once more, and the card says why', async () => {
  const host = await hostFixture({ choices: CONFIRMED });
  await host.service.refreshLiteConfirmations({
    via: 'settings',
    publishers: ['kontour', 'operator'],
  });
  await new TelemetryLocalState(host.home).daily(
    (state: {
      confirmations: Record<string, { inventoryRevision: string }>;
    }) => {
      for (const receipt of Object.values(state.confirmations))
        receipt.inventoryRevision = 'the words that said anonymous';
      return state;
    },
  );
  await host.service.stationStarted();
  const { view } = mount(host, { fresh: false });
  try {
    expect((await question()).textContent).toContain(
      'You said yes when this was called “anonymous”. That promised too much.',
    );
  } finally {
    await finish(host, view);
  }
});

test('the question waits while somebody is typing, and stays once it is there', async () => {
  const box = document.createElement('textarea');
  document.body.append(box);
  box.value = 'Fix the login pa';
  box.focus();
  const host = await hostFixture();
  const { view } = mount(host, { fresh: true });
  try {
    await settled(host);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Nor does another card take its place for a moment.
    expect(shown()).toEqual([]);

    // Sent: the box is empty again.
    box.value = '';
    fireEvent.input(box);
    await question();
    box.value = 'And one more';
    fireEvent.input(box);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shown()).toEqual(['usage-numbers-card']);
    expect(document.activeElement).toBe(box);
  } finally {
    box.remove();
    await finish(host, view);
  }
});

test('an answer that cannot be saved changes nothing, says so, and can be given again', async () => {
  const host = await hostFixture();
  const { view } = mount(host, { fresh: false });
  try {
    await question();
    const real = bridge.request.getMockImplementation()!;
    bridge.request.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? Promise.resolve(new Response('{}', { status: 500 }))
        : real(url, init),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Send the daily report' }),
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your choice wasn’t saved, and nothing is sent',
    );
    expect((await host.loader.loadAppConfig()).telemetryTier).toBeUndefined();
    bridge.request.mockImplementation(real);
    fireEvent.click(
      screen.getByRole('button', { name: 'Send the daily report' }),
    );
    await waitFor(() => expect(shown()).toEqual([]));
    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      operator: 'lite',
    });
  } finally {
    await finish(host, view);
  }
});

test('a paired device that cannot choose is not asked, and sees the next card', async () => {
  const host = await hostFixture({
    callerScope: pairingScopePresetString('read-only'),
  });
  const { view } = mount(host);
  try {
    await screen.findByTestId('codex-import-offer');
    expect(screen.queryByTestId('usage-numbers-card')).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test('Discover apps opens Apps › Discover and ends the tip', async () => {
  available(false);
  const host = await hostFixture();
  const { view, onNavigate } = mount(host);
  try {
    await screen.findByTestId('usage-numbers-card');
    fireEvent.click(screen.getByRole('button', { name: CLOSE }));
    const tip = await screen.findByTestId('apps-tip');
    fireEvent.click(within(tip).getByRole('button', { name: 'Discover apps' }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'apps', tab: 'discover' });
    await waitFor(() => expect(shown()).toEqual([]));
  } finally {
    await finish(host, view);
  }
});

test('the first Home in a browser shows no tip when no earlier card was settled; the next visit does', async () => {
  available(false);
  const host = await hostFixture({
    callerScope: pairingScopePresetString('read-only'),
  });
  const first = mount(host);
  try {
    await waitFor(() => expect(host.client.isFetching()).toBe(0));
    expect(shown()).toEqual([]);
    first.view.unmount();

    const second = mount(host);
    await screen.findByTestId('apps-tip');
    expect(shown()).toEqual(['apps-tip']);
    second.view.unmount();
  } finally {
    await finish(host, { unmount: () => {} });
  }
});

test('on a first visit the tip follows a card that was settled during it', async () => {
  const host = await hostFixture({
    callerScope: pairingScopePresetString('read-only'),
  });
  const { view } = mount(host);
  try {
    // No usage card for this caller, so the Codex offer is the first card.
    await screen.findByTestId('codex-import-offer');
    expect(screen.queryByTestId('apps-tip')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss the Codex prompts offer' }),
    );
    await screen.findByTestId('apps-tip');
    expect(shown()).toEqual(['apps-tip']);
  } finally {
    await finish(host, view);
  }
});
