/** @vitest-environment jsdom */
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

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
// The dialog has its own tests; here it only has to open and close.
vi.mock('../../setup/CodexPromptImportDialog', () => ({
  CodexPromptImportDialog: ({
    open,
    onClose,
    existingSkillNames,
  }: {
    open: boolean;
    onClose: () => void;
    existingSkillNames: readonly string[];
  }) =>
    open ? (
      <div role="dialog" aria-label="Import" data-names={existingSkillNames}>
        <button type="button" onClick={onClose}>
          Close Codex import
        </button>
      </div>
    ) : null,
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

import { resetHomeCardDismissals } from '../../../utils/home-card-dismissals';
import { SHARING_LABELS } from '../../UsageSharingChoices';
import { HomeCardSlot } from '../HomeCardSlot';

const makeTempDir = trackTempDirs();
const STORAGE_KEY = 'station.home-cards.dismissed.v1';

async function hostFixture(
  options: {
    choices?: AppConfig['telemetryTier'];
    /** Serve the caller as a paired device holding this pairing scope. */
    callerScope?: string;
    /** A notice already shown on the host, as a terminal start records it. */
    noticeAlreadyShown?: boolean;
    /** Only these publishers hold a receipt for the current notice. */
    noticeFor?: Array<'kontour' | 'operator'>;
    /** Kontour has a (Lite-only) destination, as an official build does. */
    authorEndpoint?: boolean;
    /** The host runs with Do Not Track on. */
    doNotTrack?: boolean;
    /** The operator's Detailed disclosure has been acknowledged. */
    confirmDetailed?: boolean;
  } = {},
) {
  if (options.authorEndpoint)
    build.endpoint = 'https://telemetry.kontourai.io/v1/lite/station';
  const home = makeTempDir('station-home-card-');
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  bridge.config = await loader.updateAppConfig({
    telemetryTier: options.choices ?? { operator: 'lite', kontour: 'lite' },
    productTelemetryEndpoint: 'https://receiver.test/events',
  });
  const sent: unknown[] = [];
  const logger = createLogger({ name: 'home-card-routes', level: 'error' });
  const service = new UsageTelemetryService({
    homeDir: home,
    appConfig: bridge.config,
    version: '1.2.3',
    logger,
    env: options.doNotTrack ? { DO_NOT_TRACK: '1' } : {},
    fetch: async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    },
  });
  const noticeFor =
    options.noticeFor ??
    (options.noticeAlreadyShown ? (['kontour', 'operator'] as const) : []);
  for (const publisher of noticeFor) {
    const { liteInventoryRevision } = await service.telemetryStatus();
    await service.recordLiteNotice(publisher, liteInventoryRevision);
  }
  if (options.confirmDetailed)
    await service.acknowledgeDisclosure(
      (await service.disclosure()).inventoryRevision,
      'operator',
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
        (updated: AppConfig) => service.reconfigure(updated),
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
      <HomeCardSlot fresh={props.fresh ?? true} onNavigate={onNavigate} />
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

const CARDS = ['usage-sharing-card', 'codex-import-offer', 'apps-tip'] as const;
const shown = () => CARDS.filter((id) => screen.queryByTestId(id));
const calls = (suffix: string) =>
  bridge.request.mock.calls.filter(([url]) => String(url).endsWith(suffix));
const available = (codexPrompts: boolean) => {
  imports.result = {
    data: [{ id: 'codex-prompts', available: codexPrompts }],
    isLoading: false,
  };
};

beforeEach(() => {
  bridge.request.mockClear();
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

test('without Codex prompts the apps tip follows usage sharing', async () => {
  available(false);
  const host = await hostFixture();
  const { view } = mount(host);
  try {
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    await screen.findByTestId('apps-tip');
    expect(shown()).toEqual(['apps-tip']);
  } finally {
    await finish(host, view);
  }
});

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
    // Nothing changed on it: no notice, so no count may leave, and the
    // setting is the one that was there.
    expect((await host.service.telemetryStatus()).liteNotices).toEqual({});
    expect((await host.loader.loadAppConfig()).telemetryTier).toEqual({
      kontour: 'lite',
      operator: 'lite',
    });
    await host.service.flushDaily();
    expect(host.sent).toHaveLength(0);
    // What the browser keeps is only that the card was closed.
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).toEqual({ 'usage-sharing': expect.any(String), 'home-visited': '' });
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
    { choices: { operator: 'lite', kontour: 'off' } },
    `Your choices differ between the two destinations. Choosing an option changes both.${TAIL}`,
  ],
  [
    'Anonymous with no notice recorded',
    {},
    `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${TAIL}`,
  ],
  [
    'Anonymous with a notice recorded (a start from a terminal)',
    { noticeAlreadyShown: true },
    `Station is set to send anonymous usage counts.${TAIL}`,
  ],
  [
    'Anonymous when only one publisher holds a receipt',
    { noticeFor: ['kontour'], authorEndpoint: true },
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
    'Detailed not yet confirmed, no notice',
    { choices: { operator: 'full', kontour: 'full' } },
    `Detailed usage is chosen but not yet confirmed, and nothing is sent until you save a choice.${TAIL}`,
  ],
  [
    'Detailed not yet confirmed, notice recorded',
    {
      choices: { operator: 'full', kontour: 'full' },
      noticeAlreadyShown: true,
    },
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
  const host = await hostFixture({ noticeAlreadyShown: true });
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
  const noticed = await hostFixture({ noticeAlreadyShown: true });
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

test('the Codex offer names the computer, opens the import and is made once', async () => {
  const host = await hostFixture({ noticeAlreadyShown: true });
  const { view } = mount(host);
  try {
    // Usage sharing is settled first, so the offer is the card on screen.
    await screen.findByTestId('usage-sharing-card');
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss usage sharing' }),
    );
    const offer = await screen.findByTestId('codex-import-offer');
    expect(offer.textContent).toContain('Import your Codex prompts as skills');
    expect(offer.textContent).toContain(
      'Station found a Codex prompts folder on Studio Mac. Nothing is imported until you choose.',
    );

    fireEvent.click(within(offer).getByRole('button', { name: 'Import…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import' });
    // The dialog plans skill names against the ones that exist.
    expect(dialog.getAttribute('data-names')).toBe('Review,ship');

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Close Codex import' }),
    );
    await screen.findByTestId('apps-tip');
    expect(screen.queryByTestId('codex-import-offer')).toBeNull();
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'),
    ).toHaveProperty('codex-import', '');
  } finally {
    await finish(host, view);
  }
});

test('Discover apps opens Apps › Discover and ends the tip', async () => {
  available(false);
  const host = await hostFixture({ noticeAlreadyShown: true });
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
