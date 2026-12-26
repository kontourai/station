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
vi.mock('../../../hooks/useRecoveryConfig', () => ({
  useRecoveryConfig: () => ({ data: undefined }),
  recoveryConfigKey: (...parts: unknown[]) => parts,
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
import { useTelemetryNotice } from '../../../hooks/useTelemetryNotice';
import { resetHomeCardDismissals } from '../../../utils/home-card-dismissals';
import { SHARING_LABELS } from '../../UsageSharingChoices';
import { HomeCardSlot } from '../HomeCardSlot';

const makeTempDir = trackTempDirs();
/** A choice the person has confirmed: saved, so a send rests on it. */
const CONFIRMED = { operator: 'lite', kontour: 'lite' } as const;
const STORAGE_KEY = JSON.stringify([
  'station.home-cards.dismissed.v1',
  'station-under-test',
]);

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
  return { loader, service, client, sent };
}

type Host = Awaited<ReturnType<typeof hostFixture>>;

function mount(host: Host, props: { fresh?: boolean } = {}) {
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
        <HomeCardSlot fresh={props.fresh ?? true} onNavigate={onNavigate} />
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
 * morning: Detailed events now, and yesterday's anonymous counts after the
 * clock moves on. The host was already up the day before, when its own daily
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

const CARDS = ['usage-sharing-card', 'codex-import-offer', 'apps-tip'] as const;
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

test('the usage card leaves the focus where it is when the start picture ends', async () => {
  startup.active = true;
  const box = document.createElement('textarea');
  document.body.append(box);
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await screen.findAllByRole('radio');
    box.focus();
    startup.active = false;
    for (const run of [...startup.ended]) run();
    expect(document.activeElement).toBe(box);
  } finally {
    startup.active = false;
    startup.ended.clear();
    box.remove();
    await finish(host, view);
  }
});

test('only one card shows, and closing each one reveals the next, once', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    expect(shown()).toEqual(['usage-sharing-card']);

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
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
  'only phones need the apps tip after usage sharing (mobile %s)',
  async (isMobile) => {
    mobile.mockReturnValue(isMobile);
    available(false);
    const host = await hostFixture();
    const { view } = mount(host);
    try {
      await screen.findByTestId('usage-sharing-card');
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss usage sharing' }),
      );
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
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    await screen.findByTestId('apps-tip');
    expect(screen.queryByTestId('codex-import-offer')).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test.each([
  ['off', 'off'],
  ['lite', 'lite'],
  ['full', 'full'],
] as const)(
  'the selected option is the stored setting: %s',
  async (stored, selected) => {
    const host = await hostFixture({
      choices: { operator: stored, kontour: stored },
    });
    const { view } = mount(host);
    try {
      await screen.findByTestId('usage-sharing-card');
      for (const tier of ['off', 'lite', 'full'] as const)
        expect(
          screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
          `${tier} while ${stored} is stored`,
        ).toHaveProperty('checked', tier === selected);
    } finally {
      await finish(host, view);
    }
  },
);

test('destinations that differ select nothing, and the card says so', async () => {
  const host = await hostFixture({
    choices: { operator: 'lite', kontour: 'off' },
    authorEndpoint: 'lite',
  });
  const { view } = mount(host);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    for (const tier of ['off', 'lite', 'full'] as const)
      expect(
        screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
      ).toHaveProperty('checked', false);
    expect(card.textContent).toContain('Your choices differ');
  } finally {
    await finish(host, view);
  }
});

test("Save choice is the card's secondary action, so Start keeps the one filled primary (DQ-V3)", async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    const save = screen.getByRole('button', { name: 'Save choice' });
    expect(save.classList.contains('button--secondary')).toBe(true);
    expect(save.classList.contains('button--primary')).toBe(false);
  } finally {
    await finish(host, view);
  }
});

test('closing usage sharing records no notice, writes no choice and sends nothing', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    bridge.request.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    await screen.findByTestId('codex-import-offer');

    // Nothing was asked of the host.
    expect(calls('/lite-notices')).toHaveLength(0);
    expect(calls('/acknowledgements')).toHaveLength(0);
    expect(
      calls('/config/app').filter(([, init]) => init?.method === 'PUT'),
    ).toHaveLength(0);
    // Nothing changed on it: no notice, nothing saved and nothing confirmed,
    // so no count may leave.
    expect((await host.service.telemetryStatus()).liteNotices).toEqual({});
    expect((await host.loader.loadAppConfig()).telemetryTier).toBeUndefined();
    expect((await host.service.telemetryStatus()).liteConfirmations).toEqual(
      {},
    );
    // A count is due and the host is asked to send it: it holds it back for
    // want of a confirmed choice.
    await deliver(host);
    expect(host.sent, 'a closed card let counts leave').toHaveLength(0);
    // What the browser keeps is only that the card was closed, and when: it
    // may return once, so this close is not yet final.
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).toEqual({
      'usage-sharing-later': expect.stringMatching(/^[0-9]+@/),
      'home-visited': '',
    });
    expect(screen.queryByRole('button', { name: 'Review choices' })).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test('saving a choice records the notice and writes the choice, then the next card shows', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.off }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByTestId('codex-import-offer');

    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      kontour: 'off',
      operator: 'off',
    });
    expect(
      Object.keys((await host.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
  } finally {
    await finish(host, view);
  }
});

const TAIL = ' Choose once; you can change it in Settings → Privacy & sharing.';
const lede = (card: HTMLElement) =>
  card.querySelector('.home-card__main > p')?.textContent;

test.each([
  [
    "Don't share",
    { choices: { operator: 'off', kontour: 'off' } },
    `Station is set not to send usage.${TAIL}`,
  ],
  [
    'destinations that differ',
    { choices: { operator: 'lite', kontour: 'off' }, authorEndpoint: 'lite' },
    `Your choices differ between the two destinations. Choosing an option changes both.${TAIL}`,
  ],
  [
    'Anonymous with no notice recorded',
    {},
    `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${TAIL}`,
  ],
  [
    'Anonymous, confirmed (saved, or confirmed from a terminal)',
    { choices: CONFIRMED },
    `Station is set to send anonymous usage counts.${TAIL}`,
  ],
  [
    'Anonymous when only one destination is confirmed',
    { choices: { kontour: 'lite' }, authorEndpoint: 'lite' },
    `Station is set to send anonymous usage counts.${TAIL}`,
  ],
  [
    'Do Not Track',
    { doNotTrack: true },
    'Do Not Track is on, so nothing is shared. The choice you save applies if you turn it off.',
  ],
  [
    'confirmed Detailed with no Lite notice',
    {
      choices: { operator: 'full', kontour: 'full' },
      confirmDetailed: true,
    },
    `Station is set to send detailed usage.${TAIL}`,
  ],
  [
    'Detailed not yet confirmed',
    { choices: { operator: 'full', kontour: 'full' } },
    `Detailed usage is chosen but not yet confirmed, so Station is set to send only anonymous usage counts.${TAIL}`,
  ],
] as const)(
  'the first line says what is true: %s',
  async (_state, options, expected) => {
    const host = await hostFixture(
      options as Parameters<typeof hostFixture>[0],
    );
    const { view } = mount(host);
    try {
      const card = await screen.findByTestId('usage-sharing-card');
      expect(lede(card)).toBe(expected);
      expect(
        within(card).getByText('Additional destination: receiver.test'),
      ).toBeTruthy();
      // Under Do Not Track the lede says it, so there is no second callout.
      if (options && 'doNotTrack' in options)
        expect(
          screen.queryByRole('region', { name: 'Do Not Track' }),
        ).toBeNull();
    } finally {
      await finish(host, view);
    }
  },
);

test('a notice printed to the log does not count as seen: a first visit still shows the card', async () => {
  // A terminal start prints how to confirm and records nothing.
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('checked', true);
  } finally {
    await finish(host, view);
  }
});

test('a Home that already has work is asked only what Station still needs', async () => {
  const noticed = await hostFixture({ choices: CONFIRMED });
  const first = mount(noticed, { fresh: false });
  try {
    await waitFor(() => expect(noticed.client.isFetching()).toBe(0));
    // Nothing outstanding, and the offer and the tip are for a first visit.
    expect(shown()).toEqual([]);
  } finally {
    await finish(noticed, first.view);
  }

  const outstanding = await hostFixture();
  const second = mount(outstanding, { fresh: false });
  try {
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    await waitFor(() => expect(shown()).toEqual([]));
  } finally {
    await finish(outstanding, second.view);
  }
});

test('a paired device that cannot choose is not asked, and sees the next card', async () => {
  const host = await hostFixture({
    callerScope: pairingScopePresetString('read-only'),
  });
  const { view } = mount(host);
  try {
    await screen.findByTestId('codex-import-offer');
    expect(screen.queryByTestId('usage-sharing-card')).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test.each([
  'directly',
  'after retrying the offer',
  'after retrying the dialog',
])('the Codex offer opens %s and ends when the dialog closes', async (path) => {
  const load = vi.fn(() =>
    vi.importActual('../../setup/CodexPromptImportDialog'),
  );
  if (path === 'after retrying the offer') {
    vi.doMock('../HomeSuggestion', () => {
      throw new Error('Codex offer chunk unavailable');
    });
  }
  if (path === 'after retrying the dialog') {
    load.mockImplementationOnce(() => {
      throw new Error('Codex import chunk unavailable');
    });
  }
  vi.doMock('../../setup/CodexPromptImportDialog', load);
  const host = await hostFixture({ choices: CONFIRMED });
  const { view } = mount(host);
  try {
    // Usage sharing is settled first, so the offer is the card on screen.
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    if (path === 'after retrying the offer') {
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(
        "Couldn't load the Codex import offer.",
      );
      vi.doUnmock('../HomeSuggestion');
      fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    }
    const offer = await screen.findByTestId('codex-import-offer');
    expect(offer.textContent).toContain('Import your Codex prompts as skills');
    expect(offer.textContent).toContain(
      'Station found a Codex prompts folder on Studio Mac. Nothing is imported until you choose.',
    );

    expect(load).not.toHaveBeenCalled();
    expect(imports.preview).not.toHaveBeenCalled();
    fireEvent.click(within(offer).getByRole('button', { name: 'Import…' }));
    if (path === 'after retrying the dialog') {
      const alert = await within(offer).findByRole('alert');
      expect(imports.preview).not.toHaveBeenCalled();
      expect(alert.textContent).toContain(
        "Couldn't load the Codex import dialog.",
      );
      expect(
        JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
      ).not.toHaveProperty('codex-import');
      vi.doMock('../../setup/CodexPromptImportDialog', load);
      fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    }
    const dialog = await screen.findByRole('dialog', {
      name: 'Import your Codex prompts as skills',
    });
    expect(imports.preview).toHaveBeenCalledWith('codex-prompts');
    // Both a saved skill name and a skill with only an id are reserved.
    await waitFor(() => {
      for (const name of ['review', 'ship']) {
        expect(
          within(dialog).getByRole('textbox', {
            name: `New name for ${name}`,
          }),
        ).toHaveProperty('value', `${name}-codex`);
      }
    });

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Close Codex import' }),
    );
    await screen.findByTestId('apps-tip');
    expect(screen.queryByTestId('codex-import-offer')).toBeNull();
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).toHaveProperty('codex-import', '');
  } finally {
    vi.doUnmock('../HomeSuggestion');
    vi.doUnmock('../../setup/CodexPromptImportDialog');
    await finish(host, view);
  }
});

test('Discover apps opens Apps › Discover and ends the tip', async () => {
  available(false);
  const host = await hostFixture({ choices: CONFIRMED });
  const { view, onNavigate } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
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

const TAIL2 =
  ' Choose once; you can change it in Settings → Privacy & sharing.';
const DETAILED = { operator: 'full', kontour: 'full' } as const;

test('Detailed confirmed for Kontour only: it says so, names both, and the other destination sends anonymous counts', async () => {
  // Saved Detailed with no acknowledgement for the additional destination is
  // confirmed as anonymous counts there, and Detailed goes to Kontour.
  const host = await hostFixture({
    choices: DETAILED,
    authorEndpoint: 'full',
    confirmKontour: true,
  });
  const { view } = mount(host);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(
      `Station is set to send detailed usage to Kontour. Detailed usage for the additional destination is not yet confirmed, so only anonymous usage counts are set to go there.${TAIL2}`,
    );
    await deliver(host);
    // Kontour is confirmed for Detailed events, and for its anonymous count.
    const toKontour = sentTo(host, 'telemetry.example.test');
    expect(
      toKontour.filter(
        ({ body }) => (body as { event?: string }).event !== 'station_daily',
      ).length,
      'Detailed did not go to the confirmed destination',
    ).toBe(1);
    expect(
      sentTo(host, 'receiver.test').filter(
        ({ body }) => (body as { event?: string }).event !== 'station_daily',
      ),
      'Detailed went to a destination that has not acknowledged it',
    ).toEqual([]);
    expect(
      sentTo(host, 'receiver.test').length,
      'the other destination did not get its anonymous counts',
    ).toBe(1);
  } finally {
    await finish(host, view);
  }
});

test('a choice confirmed only by a destination that has no address is ignored', async () => {
  const host = await hostFixture({
    choices: { operator: 'lite' },
    authorEndpoint: 'lite',
    noOperatorEndpoint: true,
  });
  const { view } = mount(host);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(
      `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${TAIL2}`,
    );
  } finally {
    await finish(host, view);
  }
});

test('Detailed confirmed for Kontour while the other destination lost its address reads as confirmed Detailed', async () => {
  const host = await hostFixture({
    choices: DETAILED,
    authorEndpoint: 'full',
    confirmKontour: true,
    confirmDetailed: true,
    noOperatorEndpoint: true,
  });
  const { view } = mount(host);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(`Station is set to send detailed usage.${TAIL2}`);
    // The selected option reads the same destinations as the line does.
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('checked', true);
  } finally {
    await finish(host, view);
  }
});

test('where no destination has an address the card says nothing is sent, with no choice line', async () => {
  const host = await hostFixture({ noOperatorEndpoint: true });
  const { view } = mount(host);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(
      'Station has no usage destination here, so nothing is sent. The choice you save applies if one is configured.',
    );
    // The saved choices agree (both Anonymous), so that is what is selected.
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('checked', true);
    for (const tier of ['off', 'full'] as const)
      expect(
        screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
      ).toHaveProperty('checked', false);
  } finally {
    await finish(host, view);
  }
});

test.each([
  [
    'no destination counts',
    { noOperatorEndpoint: true },
    'Station has no usage destination here, so nothing is sent. Your choices for the two destinations differ; the one you save applies to both.',
  ],
  [
    'Do Not Track is on',
    { doNotTrack: true },
    'Do Not Track is on, so nothing is shared. Your choices for the two destinations differ; the one you save applies to both once it is off.',
  ],
])(
  'with %s and saved choices that differ, the card says why nothing is selected',
  async (_state, options, line) => {
    const host = await hostFixture({
      ...options,
      choices: { operator: 'lite', kontour: 'off' },
    });
    const { view } = mount(host);
    try {
      const card = await screen.findByTestId('usage-sharing-card');
      expect(lede(card)).toBe(line);
      for (const tier of ['off', 'lite', 'full'] as const)
        expect(
          screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
        ).toHaveProperty('checked', false);
      const save = screen.getByRole('button', { name: 'Save choice' });
      expect(save).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.off }));
      expect(save).toHaveProperty('disabled', false);
    } finally {
      await finish(host, view);
    }
  },
);

const offscreen = {
  top: 5000,
  bottom: 5200,
  height: 200,
  left: 0,
  right: 390,
  width: 390,
  x: 0,
  y: 5000,
  toJSON: () => ({}),
};
const onscreen = { ...offscreen, top: 100, bottom: 300, y: 100 };

test('a failed Anonymous save changes nothing, says so, and keeps the card; the retry lands', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    vi.spyOn(host.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(
      'Your sharing choice could not be saved, and nothing was changed. Try again.',
    );
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();
    expect((await host.service.telemetryStatus()).liteNotices).toEqual({});
    await deliver(host);
    expect(host.sent, 'a failed save let counts leave').toEqual([]);
  } finally {
    await finish(host, view);
  }
});

test('positive control: the same Anonymous save landing records the notices and lets the counts go', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByTestId('codex-import-offer');
    // The saved choice is itself the confirmation, recorded as the card's own.
    const confirmations = (await host.service.telemetryStatus())
      .liteConfirmations;
    expect(Object.keys(confirmations).sort()).toEqual(['kontour', 'operator']);
    for (const receipt of Object.values(confirmations))
      expect(receipt).toMatchObject({ tier: 'lite', via: 'onboarding' });
    await deliver(host);
    expect(sentTo(host, 'receiver.test').length).toBeGreaterThan(0);
  } finally {
    await finish(host, view);
  }
});

test('a failed Detailed save leaves no acknowledgement; the same save landing confirms it', async () => {
  const host = await hostFixture({ choices: DETAILED });
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    vi.spyOn(host.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(
      'Your sharing choice could not be saved, and nothing was changed. Try again.',
    );
    expect((await host.service.disclosure()).acknowledged).toBe(false);
    expect(host.service.active).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByTestId('codex-import-offer');
    expect((await host.service.disclosure()).acknowledged).toBe(true);
  } finally {
    await finish(host, view);
  }
});

test('choices that were on screen stay seen when the person scrolls to Save', async () => {
  const host = await hostFixture();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    onscreen,
  );
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    // They were presented; now they are far above the viewport.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      offscreen,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByTestId('codex-import-offer');
    expect(
      Object.keys((await host.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
  } finally {
    await finish(host, view);
  }
});

test('choices that were never on screen are not confirmed: nothing is saved and the card says why', async () => {
  const host = await hostFixture();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    offscreen,
  );
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    bridge.request.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(
      'These choices were not on screen, so nothing was saved. Scroll to them and try again.',
    );
    expect(
      calls('/config/app').filter(([, init]) => init?.method === 'PUT'),
    ).toHaveLength(0);
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();
    expect((await host.service.telemetryStatus()).liteNotices).toEqual({});
  } finally {
    await finish(host, view);
  }
});

/** Answers as an older host does: no sign that it takes receipts with a choice. */
function asOlderHost() {
  const real = bridge.request.getMockImplementation()!;
  bridge.request.mockImplementation(async (url: string, init?: RequestInit) => {
    const response = await real(url, init);
    if (!String(url).endsWith('/api/usage-telemetry/status')) return response;
    const body = await response.json();
    delete body.data.bundledConsent;
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

test('an older host is not sent receipts it would drop: the card saves the way Settings does', async () => {
  const host = await hostFixture();
  asOlderHost();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    bridge.request.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByTestId('codex-import-offer');
    const put = calls('/config/app').find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      telemetryTier: { kontour: 'lite', operator: 'lite' },
    });
    expect(calls('/lite-notices')).toHaveLength(2);
    expect(
      Object.keys((await host.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
  } finally {
    await finish(host, view);
  }
});

test('an older host that stores the choice but not the notices does not retire the card', async () => {
  const host = await hostFixture();
  asOlderHost();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    const real = bridge.request.getMockImplementation()!;
    bridge.request.mockImplementation((url: string, init?: RequestInit) =>
      String(url).endsWith('/lite-notices')
        ? Promise.resolve(new Response(null, { status: 503 }))
        : real(url, init),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(/the notice could not be saved/);
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();
    expect(screen.queryByTestId('codex-import-offer')).toBeNull();
  } finally {
    await finish(host, view);
  }
});

test('a host that says it took the choice but ignored its receipts does not retire the card', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    const real = bridge.request.getMockImplementation()!;
    bridge.request.mockImplementation((url: string, init?: RequestInit) =>
      pathOf(url).endsWith('/config/app') && init?.method === 'PUT'
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                success: true,
                data: {},
                ignoredKeys: [{ key: 'telemetryConsent', reason: 'unknown' }],
              }),
              { status: 200 },
            ),
          )
        : real(url, init),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(
      'Your sharing choice could not be saved, and nothing was changed. Try again.',
    );
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();
  } finally {
    await finish(host, view);
  }
});

function NoticeProbe({
  remember,
  onProbe,
}: {
  remember: boolean;
  onProbe: (targets: unknown) => void;
}) {
  // Settings calls the hook with no options at all.
  const notice = useTelemetryNotice(
    true,
    remember ? { remember: true } : undefined,
  );
  return (
    <section ref={notice.element}>
      <button type="button" onClick={() => onProbe(notice.shownTargets())}>
        probe
      </button>
    </section>
  );
}

test.each([
  [true, 'Home keeps that the choices were on screen'],
  [
    false,
    'Settings checks at the moment of Save, so a scroll past them is not enough',
  ],
] as const)(
  'choices seen and then scrolled past: %s',
  async (remember: boolean, _why: string) => {
    const host = await hostFixture();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      onscreen,
    );
    const results: unknown[] = [];
    const view = render(
      <QueryClientProvider client={host.client}>
        <NoticeProbe remember={remember} onProbe={(t) => results.push(t)} />
      </QueryClientProvider>,
    );
    try {
      // Wait until the choices are known and on screen: they can be recorded.
      await waitFor(() => {
        fireEvent.click(screen.getByRole('button', { name: 'probe' }));
        expect(results.at(-1)).toBeDefined();
      });
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        offscreen,
      );
      fireEvent.click(screen.getByRole('button', { name: 'probe' }));
      expect(results.at(-1) !== undefined).toBe(remember);
    } finally {
      view.unmount();
      host.client.clear();
      host.loader.dispose();
      await host.service.shutdown();
    }
  },
);

const NOT_UNDONE =
  'Your sharing choice could not be saved or fully undone, so Station sends nothing until it is undone. Try again, or restart Station.';

test('a choice whose rollback failed says nothing is sent until it is undone, keeps the card and the pick, and a retry lands', async () => {
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save choice' }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.lite }));
    // The preference cannot be written, and then neither can the receipts be
    // put back.
    const storage = vi.spyOn(TelemetryLocalState.prototype, 'daily');
    vi.spyOn(host.loader, 'mutateAppConfig').mockImplementationOnce(
      async () => {
        storage.mockRejectedValue(new Error('daily state unavailable'));
        throw new Error('disk full');
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await screen.findByText(NOT_UNDONE);
    expect(screen.queryByText(/nothing was changed/)).toBeNull();
    // The card is still open, the pick is still picked and Save is still on.
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('checked', true);
    expect(screen.getByRole('button', { name: 'Save choice' })).toHaveProperty(
      'disabled',
      false,
    );
    await deliver(host);
    expect(host.sent, 'a count left while the choice stood un-undone').toEqual(
      [],
    );

    // Saving again while the undo still fails is refused the same way.
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await waitFor(() =>
      expect(screen.getAllByText(NOT_UNDONE).length).toBeGreaterThan(0),
    );
    expect(screen.getByTestId('usage-sharing-card')).toBeTruthy();

    // Once the undo can run, the retry saves the choice.
    storage.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }));
    await waitFor(() =>
      expect(screen.queryByTestId('usage-sharing-card')).toBeNull(),
    );
    expect(
      Object.keys((await host.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
  } finally {
    vi.restoreAllMocks();
    await finish(host, view);
  }
});

// ---- The closed usage card returns once ------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const T0 = Date.UTC(2026, 10, 20, 10);
const REVIEW = { name: 'Review choices' } as const;

/** The usage card is judged on the clock, so the tests move only `Date`. */
function atTime(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(ms));
}

/** Every state below has no standing reminder: Home has only the one card. */
function expectNoStandingReminder() {
  expect(screen.queryByRole('button', REVIEW)).toBeNull();
}

async function dispose(host: Host) {
  vi.useRealTimers();
  host.client.clear();
  host.loader.dispose();
  await host.service.shutdown();
}

/** Open Home, close the usage card, and leave. */
async function closeUsageCard(host: Host, props: { fresh: boolean }) {
  const { view } = mount(host, props);
  await screen.findByTestId('usage-sharing-card');
  fireEvent.click(
    screen.getByRole('button', { name: 'Dismiss usage sharing' }),
  );
  await waitFor(() =>
    expect(screen.queryByTestId('usage-sharing-card')).toBeNull(),
  );
  expectNoStandingReminder();
  view.unmount();
}

/** Open Home once more and say which cards are on it once it has settled. */
async function visit(host: Host, props: { fresh: boolean }) {
  const { view } = mount(host, props);
  try {
    await waitFor(() => expect(host.client.isFetching()).toBe(0));
    if (props.fresh) await screen.findByTestId('codex-import-offer');
    expectNoStandingReminder();
    return shown();
  } finally {
    view.unmount();
  }
}

test.each([
  ['a first Home', { fresh: true }, ['codex-import-offer']],
  ['a Home that already has work', { fresh: false }, []],
] as const)(
  'a closed usage card returns once, a week later, on %s',
  async (_where, props, other) => {
    const host = await hostFixture();
    atTime(T0);
    try {
      await closeUsageCard(host, props);

      atTime(T0 + 7 * DAY - MINUTE);
      expect(await visit(host, props)).toEqual(other);

      // A week on, the card is back, first in the slot and alone.
      atTime(T0 + 7 * DAY);
      const back = mount(host, props);
      await screen.findByTestId('usage-sharing-card');
      expect(shown()).toEqual(['usage-sharing-card']);
      expectNoStandingReminder();
      // It is the same card: the same first line and Save choice, and no
      // reference to having been closed.
      expect(lede(screen.getByTestId('usage-sharing-card'))).toBe(
        `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${TAIL}`,
      );
      expect(screen.getByRole('button', { name: 'Save choice' })).toBeTruthy();
      expect(screen.getByTestId('usage-sharing-card').textContent).not.toMatch(
        /closed|again|reminder|days?\b/i,
      );
      // Closing it records nothing, both times.
      bridge.request.mockClear();
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss usage sharing' }),
      );
      await waitFor(() =>
        expect(screen.queryByTestId('usage-sharing-card')).toBeNull(),
      );
      back.view.unmount();
      expect(
        calls('/config/app').filter(([, init]) => init?.method === 'PUT'),
      ).toHaveLength(0);
      expect(calls('/lite-notices')).toHaveLength(0);
      expect((await host.service.telemetryStatus()).liteConfirmations).toEqual(
        {},
      );

      // Closed a second time it is closed for good.
      atTime(T0 + 30 * DAY);
      expect(await visit(host, props)).toEqual(other);
    } finally {
      await dispose(host);
    }
  },
);

test('the returned card comes only while the choice is unconfirmed', async () => {
  const host = await hostFixture();
  atTime(T0);
  try {
    await closeUsageCard(host, { fresh: true });

    // The person confirms in Settings (or a terminal) in the meantime.
    const updated = await host.loader.updateAppConfig({
      telemetryTier: CONFIRMED,
    });
    bridge.config = updated;
    host.service.reconfigure(updated);
    await host.service.refreshLiteConfirmations({
      via: 'settings',
      publishers: ['kontour', 'operator'],
    });
    host.client.clear();

    atTime(T0 + 7 * DAY);
    // Not even a first Home brings it back.
    expect(await visit(host, { fresh: true })).toEqual(['codex-import-offer']);
  } finally {
    await dispose(host);
  }
});

test('under Do Not Track a close is final: nothing is sent, so asking again changes nothing', async () => {
  const host = await hostFixture({ doNotTrack: true });
  atTime(T0);
  try {
    await closeUsageCard(host, { fresh: true });
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).not.toHaveProperty('usage-sharing-later');
    atTime(T0 + 7 * DAY);
    expect(await visit(host, { fresh: true })).toEqual(['codex-import-offer']);
  } finally {
    await dispose(host);
  }
});

test('a close when the choice is already confirmed is final', async () => {
  const host = await hostFixture({ choices: CONFIRMED });
  atTime(T0);
  try {
    await closeUsageCard(host, { fresh: true });
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).not.toHaveProperty('usage-sharing-later');
    atTime(T0 + 7 * DAY);
    expect(await visit(host, { fresh: true })).toEqual(['codex-import-offer']);
  } finally {
    await dispose(host);
  }
});

test('changed wording starts a new cycle, with its own single return', async () => {
  const first = await hostFixture();
  atTime(T0);
  let second: Host | undefined;
  try {
    await closeUsageCard(first, { fresh: true });
    atTime(T0 + 7 * DAY);
    const back = mount(first, { fresh: true });
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('usage-sharing-card')).toBeNull(),
    );
    back.view.unmount();
    // Closed twice for this wording.
    atTime(T0 + 20 * DAY);
    expect(await visit(first, { fresh: true })).toEqual(['codex-import-offer']);
    await dispose(first);

    // Kontour now has an address: the wording is different, so the card is
    // shown again on a Home that had closed it for good, and returns once.
    second = await hostFixture({ authorEndpoint: 'lite' });
    atTime(T0 + 21 * DAY);
    await closeUsageCard(second, { fresh: true });
    atTime(T0 + 28 * DAY);
    const again = mount(second, { fresh: true });
    await screen.findByTestId('usage-sharing-card');
    expectNoStandingReminder();
    again.view.unmount();
  } finally {
    if (second) await dispose(second);
  }
});

test('the card never appears in the middle of a visit when the week passes', async () => {
  const host = await hostFixture();
  atTime(T0);
  try {
    await closeUsageCard(host, { fresh: true });
    atTime(T0 + 6 * DAY);
    const { view } = mount(host, { fresh: true });
    try {
      await screen.findByTestId('codex-import-offer');
      // The week passes while Home stays open, and everything is read again.
      atTime(T0 + 8 * DAY);
      await host.client.invalidateQueries();
      await waitFor(() => expect(host.client.isFetching()).toBe(0));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByTestId('usage-sharing-card')).toBeNull();
      expectNoStandingReminder();
    } finally {
      view.unmount();
    }
  } finally {
    await dispose(host);
  }
});

test('the first line on a current host counts a confirmed choice, never a recorded notice', async () => {
  // A notice recorded before anything was confirmed: a legacy receipt.
  const legacy = await hostFixture();
  const { liteInventoryRevision } = await legacy.service.telemetryStatus();
  for (const publisher of ['kontour', 'operator'] as const)
    await legacy.service.recordLiteNotice(publisher, liteInventoryRevision);
  const first = mount(legacy);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(
      `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${TAIL}`,
    );
  } finally {
    await finish(legacy, first.view);
  }

  const confirmed = await hostFixture({ choices: CONFIRMED });
  const second = mount(confirmed);
  try {
    const card = await screen.findByTestId('usage-sharing-card');
    expect(lede(card)).toBe(
      `Station is set to send anonymous usage counts.${TAIL}`,
    );
  } finally {
    await finish(confirmed, second.view);
  }
});
